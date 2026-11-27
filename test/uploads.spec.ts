import type { Request } from 'express';
import { uploadBaseUrl } from '../src/uploads/uploads.module';

describe('uploadBaseUrl', () => {
  const originalPublicUrl = process.env.PUBLIC_URL;
  const request = {
    protocol: 'http',
    get: jest.fn().mockReturnValue('192.168.1.12:5000'),
  } as unknown as Request;

  afterEach(() => {
    if (originalPublicUrl === undefined) delete process.env.PUBLIC_URL;
    else process.env.PUBLIC_URL = originalPublicUrl;
  });

  it('uses the request host when no public URL is configured', () => {
    delete process.env.PUBLIC_URL;
    expect(uploadBaseUrl(request)).toBe('http://192.168.1.12:5000');
  });

  it('uses the configured public URL without trailing slashes', () => {
    process.env.PUBLIC_URL = 'https://api.example.com///';
    expect(uploadBaseUrl(request)).toBe('https://api.example.com');
  });
});
