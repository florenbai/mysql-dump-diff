export function missingSchemaPrivileges(grants: string[], database: string, statements: string[]): string[] {
  const needed = new Set<string>();
  for (const statement of statements) {
    const verb = statement.trim().split(/\s+/)[0]?.toUpperCase() ?? '';
    if (verb === 'CREATE' || verb === 'ALTER' || verb === 'DROP') needed.add(verb);
    if (/ADD\s+(?:UNIQUE\s+|FULLTEXT\s+|SPATIAL\s+)?INDEX/i.test(statement) || /DROP\s+INDEX/i.test(statement)) needed.add('INDEX');
    if (/FOREIGN\s+KEY/i.test(statement)) needed.add('REFERENCES');
  }
  let all = false;
  const have = new Set<string>();
  for (const grant of grants) {
    const scope = /ON\s+(\*|`[^`]+`|[A-Za-z0-9_]+)\./i.exec(grant);
    if (!scope) continue;
    const schema = scope[1].replaceAll('`', '');
    if (schema !== '*' && schema.toLowerCase() !== database.toLowerCase()) continue;
    const privileges = /^GRANT\s+(.+?)\s+ON\s+/i.exec(grant)?.[1] ?? '';
    if (/^ALL(?:\s+PRIVILEGES)?$/i.test(privileges.trim())) all = true;
    for (const privilege of privileges.split(',')) have.add(privilege.trim().toUpperCase());
  }
  if (all) return [];
  return [...needed].filter((privilege) => !have.has(privilege)).sort();
}
