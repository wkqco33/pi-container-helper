export interface ContainerImage {
  repository: string;
  tag: string;
  id: string;
  size: string;
  created: string;
}

export interface ParsedImages {
  images: ContainerImage[];
  skippedLines: number;
}

/**
 * Parse `docker images --format '{{json .}}'` NDJSON.
 *
 * Docker and Podman emit one JSON object per line. A malformed or empty-object
 * line is counted instead of failing the listing, so partial output stays
 * inspectable.
 */
export function parseImagesNdjson(output: string): ParsedImages {
  const images: ContainerImage[] = [];
  let skippedLines = 0;
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      skippedLines += 1;
      continue;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      skippedLines += 1;
      continue;
    }
    const record = parsed as Record<string, unknown>;
    const text = (value: unknown): string => (typeof value === 'string' ? value : '');
    const repository = text(record.Repository) || '<none>';
    const tag = text(record.Tag) || '<none>';
    const id = text(record.ID) || text(record.Id) || text(record.ImageID);
    if (repository === '<none>' && !id) {
      skippedLines += 1;
      continue;
    }
    images.push({
      repository,
      tag,
      id,
      size: text(record.Size) || text(record.VirtualSize),
      created: text(record.CreatedAt) || text(record.CreatedSince),
    });
  }
  return { images, skippedLines };
}

/** Reference used when reporting an image (`repo:tag`, or the id when untagged). */
export function imageRef(image: ContainerImage): string {
  if (image.repository === '<none>') return image.id || '<none>';
  if (image.tag === '<none>') return image.repository;
  return `${image.repository}:${image.tag}`;
}

/**
 * Prefix filter matched against the repository, the full reference, and the
 * repository basename, so `condev-rust` and `wkqco33/condev-` both match
 * `wkqco33/condev-rust:stable`.
 */
export function filterImagesByPrefix(images: ContainerImage[], prefix: string): ContainerImage[] {
  const trimmed = prefix.trim();
  if (!trimmed) return images;
  return images.filter((image) => {
    const slash = image.repository.lastIndexOf('/');
    const basename = slash === -1 ? image.repository : image.repository.slice(slash + 1);
    const basenameRef = image.tag === '<none>' ? basename : `${basename}:${image.tag}`;
    return (
      image.repository.startsWith(trimmed) ||
      imageRef(image).startsWith(trimmed) ||
      basename.startsWith(trimmed) ||
      basenameRef.startsWith(trimmed)
    );
  });
}
