import { BadRequestException, Controller, Module, Post, Req, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { ApiTags } from '@nestjs/swagger';
import { v2 as cloudinary } from 'cloudinary';
import { randomBytes } from 'crypto';
import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import type { Request } from 'express';

const ALLOWED: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
function sniff(buf: Buffer) { // verify magic bytes, don't trust the client mime type
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  return null;
}

export function uploadBaseUrl(req: Request) {
  return (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
}

@ApiTags('uploads')
@Controller('uploads')
export class UploadsController {
  @Post('image')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } }))
  async image(@Req() req: Request, @UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new BadRequestException('No file uploaded');
    const mime = sniff(file.buffer);
    if (!mime || !ALLOWED[mime]) throw new BadRequestException('Only JPG, PNG or WEBP images up to 5MB are allowed');
    const cloudinaryConfigured = !!(process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET);
    if (cloudinaryConfigured) {
      cloudinary.config({ cloud_name: process.env.CLOUDINARY_CLOUD_NAME, api_key: process.env.CLOUDINARY_API_KEY, api_secret: process.env.CLOUDINARY_API_SECRET });
      const url = await new Promise<string>((resolve, reject) =>
        cloudinary.uploader.upload_stream({ folder: 'white-house', resource_type: 'image' }, (e, r) => (e || !r ? reject(e) : resolve(r.secure_url))).end(file.buffer));
      return { url };
    }
    // Local fallback for development (served from /uploads).
    const dir = join(process.cwd(), 'uploads'); mkdirSync(dir, { recursive: true });
    const name = `${randomBytes(12).toString('hex')}.${ALLOWED[mime]}`;
    writeFileSync(join(dir, name), file.buffer);
    return { url: `${uploadBaseUrl(req)}/uploads/${name}` };
  }
}
@Module({ controllers: [UploadsController] })
export class UploadsModule {}
