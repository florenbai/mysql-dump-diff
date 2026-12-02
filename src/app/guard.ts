export function isSameDatabase(
  source: { serverUuid: string; database: string },
  target: { serverUuid: string; database: string },
): boolean {
  return source.serverUuid === target.serverUuid && source.database === target.database;
}
