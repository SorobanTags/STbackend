import * as fs from 'fs';
import * as path from 'path';

describe('Prisma schema foreign key indexes (#243)', () => {
  it('ensures every @relation foreign key has a covering index', () => {
    const schemaPath = path.resolve(__dirname, '../../../prisma/schema.prisma');
    const content = fs.readFileSync(schemaPath, 'utf8');
    const models = content.split(/(?=^model\s+\w+\s*\{)/m);

    const missing: Array<{ model: string; fields: string[] }> = [];

    for (const modelBlock of models) {
      const headerMatch = modelBlock.match(/^model\s+(\w+)\s*\{/);
      if (!headerMatch) continue;
      const modelName = headerMatch[1];

      const indexedLeadingCols = new Set<string>();

      for (const line of modelBlock.split('\n')) {
        const fieldMatch = line.match(/^\s+(\w+)\s+\S+.*@(id|unique)\b/);
        if (fieldMatch) {
          indexedLeadingCols.add(fieldMatch[1]);
        }
      }

      const indexRegex = /@@(?:index|unique|id)\(\[([^\]]+)\]/g;
      let idxMatch: RegExpExecArray | null;
      while ((idxMatch = indexRegex.exec(modelBlock)) !== null) {
        const cols = idxMatch[1].split(',').map((c) => c.trim().split('(')[0]);
        if (cols[0]) indexedLeadingCols.add(cols[0]);
      }

      const relationRegex = /@relation\([^)]*fields:\s*\[([^\]]+)\]/g;
      let relMatch: RegExpExecArray | null;
      while ((relMatch = relationRegex.exec(modelBlock)) !== null) {
        const cols = relMatch[1].split(',').map((c) => c.trim());
        if (cols[0] && !indexedLeadingCols.has(cols[0])) {
          missing.push({ model: modelName, fields: cols });
        }
      }
    }

    expect(missing).toEqual([]);
  });
});
