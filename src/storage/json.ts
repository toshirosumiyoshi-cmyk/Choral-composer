/**
 * 正式保存形式（JSON）。schemaVersion による移行と、読み込み時の構造検証を行う。
 * 読み込みはトランザクション：失敗したら例外を投げ、呼び出し側の既存データは変えない。
 */
import { SCHEMA_VERSION, type Project } from '../domain/types';
import { validateProject } from '../domain/validate';

export const FILE_FORMAT = 'choral-composer';

export interface ProjectFile {
  readonly format: typeof FILE_FORMAT;
  readonly schemaVersion: number;
  readonly savedAt: string;
  readonly project: Project;
}

export function serializeProject(project: Project, now = new Date()): string {
  const file: ProjectFile = { format: FILE_FORMAT, schemaVersion: SCHEMA_VERSION, savedAt: now.toISOString(), project };
  return JSON.stringify(file, null, 1);
}

type Migration = (raw: Record<string, unknown>) => Record<string, unknown>;
/** schemaVersion n → n+1 の移行関数。将来ここに追加する。 */
const MIGRATIONS: Record<number, Migration> = {
  // 1 → 2：連符・和声ラベル・強弱の配列を追加
  1: (p) => ({ ...p, tuplets: [], harmonies: [], directions: [] }),
  // 2 → 3：追加はすべて任意項目（既存データはそのまま有効）
  2: (p) => p,
};

export class ImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImportError';
  }
}

export function deserializeProject(text: string): Project {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ImportError('JSON として読み込めません');
  }
  if (!raw || typeof raw !== 'object') throw new ImportError('ファイル形式が不正です');
  const file = raw as Partial<ProjectFile>;
  if (file.format !== FILE_FORMAT) throw new ImportError('このアプリのファイルではありません');
  let version = Number(file.schemaVersion);
  let proj = file.project as unknown as Record<string, unknown>;
  if (!proj || typeof proj !== 'object') throw new ImportError('project がありません');
  if (version > SCHEMA_VERSION) throw new ImportError(`新しい版のアプリで保存されたファイルです（schema ${version}）`);
  while (version < SCHEMA_VERSION) {
    const m = MIGRATIONS[version];
    if (!m) throw new ImportError(`schema ${version} からの移行に対応していません`);
    proj = m(proj);
    version += 1;
  }
  const project = { ...(proj as unknown as Project), schemaVersion: SCHEMA_VERSION };
  for (const key of ['parts', 'lanes', 'measures', 'ties', 'slurs', 'lyrics', 'tuplets', 'harmonies', 'directions'] as const) {
    if (!Array.isArray(project[key])) throw new ImportError(`${key} が配列ではありません`);
  }
  if (!project.events || typeof project.events !== 'object') throw new ImportError('events がありません');
  let errors;
  try {
    errors = validateProject(project).filter((i) => i.severity === 'error');
  } catch (e) {
    throw new ImportError(`検証中にエラー: ${(e as Error).message}`);
  }
  if (errors.length > 0) throw new ImportError(`データに問題があります:\n${errors.slice(0, 10).map((e) => e.message).join('\n')}`);
  return project;
}
