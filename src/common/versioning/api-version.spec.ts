// Issue #186: API versioning and deprecation policy.
import { BadRequestException, Controller, Get, GoneException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { of } from 'rxjs';
import { API_DEPRECATION_KEY, Deprecated, deprecationHeaders, resolveApiVersion, validateDeprecation } from './api-version';
import { ApiVersionInterceptor } from './api-version.interceptor';
import { DeprecationUsageService } from './deprecation-usage.service';

describe('API versioning (#186)', () => {
  describe('policy helpers', () => {
    it('derives the major version from API_PREFIX', () => {
      expect(resolveApiVersion('api/v1')).toBe('v1');
      expect(resolveApiVersion('/api/V2/')).toBe('v2');
      expect(resolveApiVersion('api')).toBe('v1');
      expect(resolveApiVersion(undefined)).toBe('v1');
    });

    it('enforces the minimum notice periods', () => {
      expect(() => validateDeprecation({ since: '2027-01-01', sunset: '2027-03-01' })).toThrow('90 days');
      expect(() => validateDeprecation({ since: '2027-01-01', sunset: '2027-04-01' })).not.toThrow();
      expect(() => validateDeprecation({ since: '2027-01-01', sunset: '2027-05-01', kind: 'critical' })).toThrow('180 days');
      expect(() => validateDeprecation({ since: '2027-01-01', sunset: '2027-01-08', kind: 'security' })).not.toThrow();
      expect(() => validateDeprecation({ since: 'soon', sunset: '2027-01-08' })).toThrow('ISO dates');
    });

    it('fails at decoration time, so a bad deprecation breaks the build', () => {
      expect(() => {
        @Controller('x')
        class Bad {
          @Get()
          @Deprecated({ since: '2027-01-01', sunset: '2027-01-15' })
          handler() {}
        }
        return Bad;
      }).toThrow('90 days');
    });

    it('formats the documented headers', () => {
      const info = validateDeprecation({
        since: '2026-01-01T00:00:00Z',
        sunset: '2026-04-01T00:00:00Z',
        replacement: '/api/v1/new-endpoint',
        link: 'https://api.example.com/docs/changelog#old',
      });
      expect(deprecationHeaders(info)).toEqual({
        Deprecation: '@1767225600',
        Sunset: 'Wed, 01 Apr 2026 00:00:00 GMT',
        Link: '<https://api.example.com/docs/changelog#old>; rel="deprecation"; type="text/html"',
        Warning: '299 - "This endpoint is deprecated and will be removed on 2026-04-01. Use /api/v1/new-endpoint instead."',
      });
    });
  });

  describe('ApiVersionInterceptor', () => {
    class Demo {
      @Deprecated({ since: '2026-01-01', sunset: '2099-01-01', replacement: '/api/v1/new' })
      old() {}

      @Deprecated({ since: '2020-01-01', sunset: '2020-06-01', replacement: '/api/v1/new' })
      gone() {}

      current() {}
    }

    const make = () => {
      const usage = new DeprecationUsageService();
      jest.spyOn((usage as any).logger, 'warn').mockImplementation(() => undefined);
      const config = { get: (_: string, d: string) => d } as any;
      return { usage, interceptor: new ApiVersionInterceptor(new Reflector(), usage, config) };
    };

    const ctx = (handler: () => void, headers: Record<string, string> = {}) => {
      const res = { headers: {} as Record<string, string>, setHeader(k: string, v: string) { this.headers[k] = v; } };
      const req = { method: 'GET', url: '/api/v1/demo', route: { path: '/api/v1/demo' }, headers, user: { id: 'u1' } };
      return {
        res,
        context: {
          getType: () => 'http',
          getHandler: () => handler,
          getClass: () => Demo,
          switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
        } as any,
      };
    };
    const next = { handle: () => of('ok') };

    it('adds X-API-Version to every response', () => {
      const { interceptor } = make();
      const { context, res } = ctx(Demo.prototype.current);
      interceptor.intercept(context, next);
      expect(res.headers).toEqual({ 'X-API-Version': 'v1' });
    });

    it('adds deprecation headers and records usage', () => {
      const { interceptor, usage } = make();
      const { context, res } = ctx(Demo.prototype.old, { 'user-agent': 'frontend/1.2' });
      interceptor.intercept(context, next);
      expect(res.headers.Deprecation).toMatch(/^@\d+$/);
      expect(res.headers.Sunset).toBe('Thu, 01 Jan 2099 00:00:00 GMT');
      expect(usage.snapshot()).toEqual([
        expect.objectContaining({ route: 'GET /api/v1/demo', calls: 1, userAgents: ['frontend/1.2'] }),
      ]);
    });

    it('answers 410 Gone after the sunset date', () => {
      const { interceptor } = make();
      expect(() => interceptor.intercept(ctx(Demo.prototype.gone).context, next)).toThrow(GoneException);
    });

    it('rejects a request for a version this deployment does not serve', () => {
      const { interceptor } = make();
      expect(() => interceptor.intercept(ctx(Demo.prototype.current, { 'x-api-version': '2' }).context, next)).toThrow(BadRequestException);
      expect(() => interceptor.intercept(ctx(Demo.prototype.current, { 'accept-version': 'v1.3' }).context, next)).not.toThrow();
    });

    it('stores the parsed policy on the handler', () => {
      expect(Reflect.getMetadata(API_DEPRECATION_KEY, Demo.prototype.old).kind).toBe('standard');
    });
  });
});
