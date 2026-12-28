import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';

function sourceFiles(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory)) {
    const fullPath = join(directory, entry);
    const stat = statSync(fullPath);
    if (stat.isDirectory()) files.push(...sourceFiles(fullPath));
    else if (entry.endsWith('.ts') || entry.endsWith('.js')) files.push(fullPath);
  }
  return files;
}

describe('environment variable documentation', () => {
  it('documents variables used by application source', () => {
    const documented = readFileSync(
      join(process.cwd(), 'docs/ENVIRONMENT_VARIABLES_AND_SECRETS.md'),
      'utf8',
    );
    const names = new Set<string>();

    for (const file of sourceFiles(join(process.cwd(), 'src'))) {
      const source = readFileSync(file, 'utf8');
      for (const match of source.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)) {
        if (match[1] !== 'npm_package_version') names.add(match[1]);
      }
      for (const match of source.matchAll(/config(?:Service)?\.get(?:<[^>]+>)?\(['"]([A-Z][A-Z0-9_]*)/g)) {
        names.add(match[1]);
      }
    }

    const validation = readFileSync(
      join(process.cwd(), 'src/config/env.validation.ts'),
      'utf8',
    );
    for (const match of validation.matchAll(/^\s{2}([A-Z][A-Z0-9_]*)[?]?:/gm)) {
      names.add(match[1]);
    }

    const missing = [...names].filter((name) => !documented.includes(name)).sort();
    expect(missing).toEqual([]);
  });

  it('keeps placeholder-only environment examples', () => {
    const example = readFileSync(join(process.cwd(), '.env.example'), 'utf8');
    expect(example).not.toMatch(/postgresql:\/\/(?!replace-user)[^:\s]+:[^@\s]+@[^/]+/);
    expect(example).not.toMatch(/(?:ghp_|github_pat_|AIza|sk_live_|rk_live_)[A-Za-z0-9_-]+/);
  });
});
