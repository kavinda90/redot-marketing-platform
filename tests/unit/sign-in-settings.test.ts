import { describe, expect, test } from 'vitest';
import { errorCode, settings } from '../../src/auth/provider';

const env = {
  APP_URL: 'https://staff.redot.test',
  AUTH_CLIENT_ID: 'id',
  AUTH_CLIENT_SECRET: 'secret',
  AUTH_EMAIL_DOMAIN: 'Redot.Global',
};

describe('sign-in settings', () => {
  test('the issuer defaults to Zoho and the domain is lower case', () => {
    expect(settings(env)?.issuer.href).toBe('https://accounts.zoho.com/');
    expect(settings(env)?.domain).toBe('redot.global');
  });

  test.each(['APP_URL', 'AUTH_CLIENT_ID', 'AUTH_CLIENT_SECRET', 'AUTH_EMAIL_DOMAIN'])('is not set up without %s', (name) => {
    expect(settings({ ...env, [name]: '' })).toBeNull();
  });

  test.each(['http://localhost:9000', 'http://127.0.0.1:9000', 'https://accounts.zoho.eu'])('accepts the issuer %s', (issuer) => {
    expect(settings({ ...env, AUTH_ISSUER: issuer })).not.toBeNull();
  });

  test.each(['http://accounts.zoho.com', 'http://localhost.evil.test', 'ftp://localhost', 'not a url'])(
    'refuses the issuer %s',
    (issuer) => {
      expect(settings({ ...env, AUTH_ISSUER: issuer })).toBeNull();
    },
  );
});

test('only a fixed-looking error code reaches the log', () => {
  expect(errorCode({ code: 'OAUTH_TIMEOUT' })).toBe('OAUTH_TIMEOUT');
  expect(errorCode({ code: 'someone@redot.global' })).toBe('unknown');
  expect(errorCode(null)).toBe('unknown');
});
