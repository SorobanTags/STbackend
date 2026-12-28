import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { createOpenApiDocument } from './swagger';

@ApiBearerAuth()
@Controller('sample')
class SampleController {
  @Get()
  get() {
    return {};
  }
}

const root = join(__dirname, '..');
const controllers = (readdirSync(root, { recursive: true }) as string[]).filter((file) =>
  file.endsWith('.controller.ts'),
);
const count = (source: string, pattern: RegExp) => (source.match(pattern) ?? []).length;

describe('OpenAPI documentation', () => {
  it('declares the security scheme that endpoints reference', async () => {
    const module = await Test.createTestingModule({ controllers: [SampleController] }).compile();
    const app = module.createNestApplication();
    await app.init();
    const document = createOpenApiDocument(app);
    expect(document.components?.securitySchemes).toHaveProperty('bearer');
    expect(document.paths['/sample'].get?.security).toEqual([{ bearer: [] }]);
    await app.close();
  });

  it.each(controllers)('%s documents every endpoint', (file) => {
    const source = readFileSync(join(root, file), 'utf8');
    expect(source).toMatch(/@ApiTags\(/);
    expect(count(source, /@ApiOperation\(/g)).toBeGreaterThanOrEqual(
      count(source, /^\s*@(Get|Post|Put|Patch|Delete|All)\(/gm),
    );
    if (/@UseGuards\([^)]*JwtAuthGuard/.test(source)) {
      expect(source).toMatch(/@ApiBearerAuth\(/);
    }
  });
});
