import { readPhotoMeta } from '../../lib/images';

/**
 * Spotting a photo that is already on the project. Each photo remembers the
 * file it came from: its name, its size and, when the camera recorded it, the
 * moment it was taken. Choosing the same picture again gives the same key.
 */

const known = new WeakMap<File, Promise<string>>();

/** The key for a chosen file. Reads only the first part of the file, where the camera's details are. */
export function photoKey(file: File): Promise<string> {
  let p = known.get(file);
  if (!p) {
    p = readPhotoMeta(file).then((meta) => {
      const when = meta.takenOn ? `${meta.takenOn}T${meta.takenTime ?? ''}` : '';
      return `${file.name.trim().toLowerCase()}|${file.size}|${when}`;
    });
    known.set(file, p);
  }
  return p;
}

export interface Chosen {
  file: File;
  key: string;
}

/**
 * Splits a batch into the photos that are new and the ones already on the
 * project (or already on their way up). The same file chosen twice in one go
 * is only counted once.
 */
export function sortOutRepeats(files: File[], keys: string[], already: ReadonlySet<string>): { fresh: Chosen[]; repeats: Chosen[] } {
  const fresh: Chosen[] = [];
  const repeats: Chosen[] = [];
  const seen = new Set<string>();
  files.forEach((file, i) => {
    const key = keys[i] ?? '';
    if (seen.has(key)) return;
    seen.add(key);
    (already.has(key) ? repeats : fresh).push({ file, key });
  });
  return { fresh, repeats };
}
