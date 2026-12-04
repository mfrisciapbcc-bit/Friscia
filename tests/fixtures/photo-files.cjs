/**
 * Test pictures for the Photos end-to-end test.
 *
 * Nothing here is a real photo: pictures are drawn on a canvas in the test
 * browser, and the camera details (EXIF: which way up, when it was taken) are
 * written into the file here, byte by byte, so each case is exact.
 */

/** A JPEG "Exif" header segment carrying an orientation and, optionally, the date and time the picture was taken. */
function exifSegment({ orientation = 1, taken } = {}) {
  const entries = taken ? 2 : 1;
  const ifd0Size = 2 + entries * 12 + 4;
  const exifIfdAt = 8 + ifd0Size;
  const header = Buffer.from([0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08]); // big-endian TIFF, first directory at 8
  const ifd0 = Buffer.alloc(ifd0Size);
  ifd0.writeUInt16BE(entries, 0);
  // Orientation (0x0112), SHORT
  ifd0.writeUInt16BE(0x0112, 2);
  ifd0.writeUInt16BE(3, 4);
  ifd0.writeUInt32BE(1, 6);
  ifd0.writeUInt16BE(orientation, 10);
  let tiff = Buffer.concat([header, ifd0]);
  if (taken) {
    // Pointer to the Exif directory (0x8769), LONG
    ifd0.writeUInt16BE(0x8769, 14);
    ifd0.writeUInt16BE(4, 16);
    ifd0.writeUInt32BE(1, 18);
    ifd0.writeUInt32BE(exifIfdAt, 22);
    const exifIfd = Buffer.alloc(2 + 12 + 4);
    exifIfd.writeUInt16BE(1, 0);
    // DateTimeOriginal (0x9003), ASCII, 20 bytes, stored right after this directory
    exifIfd.writeUInt16BE(0x9003, 2);
    exifIfd.writeUInt16BE(2, 4);
    exifIfd.writeUInt32BE(20, 6);
    exifIfd.writeUInt32BE(exifIfdAt + exifIfd.length, 10);
    tiff = Buffer.concat([header, ifd0, exifIfd, Buffer.from(`${taken}\0`, 'latin1')]);
  }
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const head = Buffer.alloc(4);
  head.writeUInt16BE(0xffe1, 0);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
}

/** Puts camera details into a JPEG, right after its first two bytes. */
function withExif(jpeg, details) {
  return Buffer.concat([jpeg.subarray(0, 2), exifSegment(details), jpeg.subarray(2)]);
}

/**
 * Draws a picture in the browser and returns it as a JPEG (or PNG) buffer.
 * `corner` paints a solid red square in the raw top-left corner, used to check which way up a picture ends up.
 */
async function drawPicture(page, { width, height, label = '', hue = 210, corner = false, type = 'image/jpeg', quality = 0.8, transparent = false }) {
  const b64 = await page.evaluate(
    async ({ width, height, label, hue, corner, type, quality, transparent }) => {
      const c = document.createElement('canvas');
      c.width = width;
      c.height = height;
      const g = c.getContext('2d');
      if (!transparent) {
        const sky = g.createLinearGradient(0, 0, 0, height);
        sky.addColorStop(0, `hsl(${hue} 55% 78%)`);
        sky.addColorStop(0.62, `hsl(${hue} 45% 90%)`);
        sky.addColorStop(0.62, `hsl(${(hue + 150) % 360} 18% 46%)`);
        sky.addColorStop(1, `hsl(${(hue + 150) % 360} 20% 30%)`);
        g.fillStyle = sky;
        g.fillRect(0, 0, width, height);
        // a few plain blocks so no two pictures look the same
        let seed = hue * 7 + width;
        const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
        for (let i = 0; i < 5; i++) {
          const w = width * (0.1 + rnd() * 0.18);
          const h = height * (0.15 + rnd() * 0.35);
          g.fillStyle = `hsl(${(hue + 20 + i * 37) % 360} ${20 + rnd() * 25}% ${38 + rnd() * 30}%)`;
          g.fillRect(width * (0.04 + i * 0.19), height * 0.62 - h, w, h);
        }
      }
      if (label) {
        g.fillStyle = transparent ? '#1f45c8' : 'rgba(0,0,0,0.72)';
        g.font = `bold ${Math.round(Math.min(width, height) / 9)}px sans-serif`;
        g.textBaseline = 'bottom';
        g.fillText(label, width * 0.05, height * 0.95);
      }
      if (corner) {
        g.fillStyle = '#ff0000';
        g.fillRect(0, 0, Math.round(width / 4), Math.round(height / 4));
      }
      const blob = await new Promise((r) => c.toBlob(r, type, quality));
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let s = '';
      for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(s);
    },
    { width, height, label, hue, corner, type, quality, transparent },
  );
  return Buffer.from(b64, 'base64');
}

/**
 * Bytes shaped like an iPhone HEIC file: the right first box, a date the way
 * a camera writes it, and then nothing a browser can draw. Chrome cannot open
 * HEIC, which is exactly the case being tested.
 */
function fakeHeic({ taken } = {}) {
  const ftyp = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic', 'latin1'), Buffer.from([0, 0, 0, 0]), Buffer.from('mif1heic', 'latin1')]);
  const exif = taken ? exifSegment({ taken }).subarray(4) : Buffer.alloc(0); // "Exif\0\0" + TIFF, without the JPEG wrapper
  const filler = Buffer.alloc(4096, 0x5a);
  return Buffer.concat([ftyp, Buffer.from([0, 0, 0, 6]), exif, filler]);
}

module.exports = { exifSegment, withExif, drawPicture, fakeHeic };
