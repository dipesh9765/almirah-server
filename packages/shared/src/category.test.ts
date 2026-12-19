import { describe, expect, it } from 'vitest';
import { categoryFor, CATEGORIES } from './category.js';

const JPG = 'image/jpeg';
const MP4 = 'video/mp4';
const PDF = 'application/pdf';

describe('categoryFor', () => {
  const table: [string, string, string, (typeof CATEGORIES)[number]][] = [
    ['vivo camera photo', 'DCIM/Camera/IMG_20240101_101010.jpg', JPG, 'camera'],
    ['camera video stays camera', 'DCIM/Camera/VID_1.mp4', MP4, 'camera'],
    ['dcim screenshots', 'DCIM/Screenshots/Screenshot_1.png', 'image/png', 'screenshots'],
    ['pictures screenshots', 'Pictures/Screenshots/a.png', 'image/png', 'screenshots'],
    ['whatsapp media', 'Android/media/com.whatsapp/WhatsApp/Media/WhatsApp Images/a.jpg', JPG, 'whatsapp'],
    [
      'whatsapp video wins over videos',
      'Android/media/com.whatsapp/WhatsApp/Media/WhatsApp Video/a.mp4',
      MP4,
      'whatsapp',
    ],
    ['whatsapp wins over screenshots', 'WhatsApp/Screenshots/a.png', 'image/png', 'whatsapp'],
    ['screenshots video is screenshots', 'Pictures/Screenshots/rec.mp4', MP4, 'screenshots'],
    ['download jpg', 'Download/pic.jpg', JPG, 'downloads'],
    ['download pdf is documents (mime before path)', 'Download/a.pdf', PDF, 'documents'],
    ['download video is videos', 'Download/a.mp4', MP4, 'videos'],
    ['documents pdf', 'Documents/a.pdf', PDF, 'documents'],
    [
      'documents docx',
      'Documents/a.docx',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'documents',
    ],
    [
      'documents xlsx',
      'Documents/a.xlsx',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'documents',
    ],
    ['documents xls', 'Documents/a.xls', 'application/vnd.ms-excel', 'documents'],
    ['documents doc', 'Documents/a.doc', 'application/msword', 'documents'],
    ['documents odt', 'Documents/a.odt', 'application/vnd.oasis.opendocument.text', 'documents'],
    ['documents txt', 'Documents/a.txt', 'text/plain', 'documents'],
    ['video outside camera', 'Movies/trip.mp4', MP4, 'videos'],
    ['windows backslashes', 'DCIM\\Camera\\IMG.jpg', JPG, 'camera'],
    ['windows backslash whatsapp', 'Android\\media\\com.whatsapp\\WhatsApp\\Media\\a.mp4', MP4, 'whatsapp'],
    ['upper case', 'DCIM/CAMERA/IMG.JPG', JPG, 'camera'],
    ['lower case', 'dcim/camera/img.jpg', JPG, 'camera'],
    ['upper-case mime', 'Movies/a.mp4', 'VIDEO/MP4', 'videos'],
    ['leading slash', '/DCIM/Camera/a.jpg', JPG, 'camera'],
    ['double slashes', 'DCIM//Camera//a.jpg', JPG, 'camera'],
    ['devanagari under camera', 'DCIM/Camera/फोटो.jpg', JPG, 'camera'],
    ['devanagari folder unknown', 'चित्र/फोटो.jpg', JPG, 'other'],
    ['devanagari folder video', 'चलचित्र/क्लिप.mp4', MP4, 'videos'],
    ['empty path jpg', '', JPG, 'other'],
    ['empty path and mime', '', '', 'other'],
    ['empty path video', '', MP4, 'videos'],
    ['unknown', 'Music/a.mp3', 'audio/mpeg', 'other'],
    ['octet-stream', 'Pictures/a.bin', 'application/octet-stream', 'other'],
    ['camera must be under dcim', 'Camera/a.jpg', JPG, 'other'],
    ['folder named like whatsapp but not equal', 'MyWhatsAppBackup/a.jpg', JPG, 'other'],
    [
      'whatsapp business',
      'Android/media/com.whatsapp.w4b/WhatsApp Business/Media/WhatsApp Business Images/a.jpg',
      JPG,
      'whatsapp',
    ],
    ['whatsapp-like folder with dash is not whatsapp', 'WhatsApp-old/a.jpg', JPG, 'other'],
    ['downloads plural (some OEMs)', 'Downloads/pic.jpg', JPG, 'downloads'],
    ['csv is a document', 'Documents/a.csv', 'text/csv', 'documents'],
    ['vcard is not a document', 'Documents/a.vcf', 'text/x-vcard', 'other'],
    ['calendar is not a document', 'Documents/a.ics', 'text/calendar', 'other'],
    ['mime parameters are tolerated', 'Documents/a.txt', 'text/plain; charset=utf-8', 'documents'],
    ['plain-text lookalike is not a document', 'Documents/a.x', 'text/plainish', 'other'],
  ];

  it.each(table)('%s', (_n, path, mime, expected) => {
    expect(categoryFor(path, mime)).toBe(expected);
  });

  it('always returns a known category', () => {
    for (const [, p, m] of table) expect(CATEGORIES).toContain(categoryFor(p, m));
  });
});
