export type ImportProgress = { index: number; name: string } & (
  { status: 'copying' | 'failed' } | { status: 'saved'; path: string }
);

interface Documents {
  resolveName: (uri: string) => Promise<string>;
  copy: (photo: { uri: string; name: string }) => Promise<string>;
}

export async function* importPhotos(uris: string[], documents: Documents): AsyncGenerator<ImportProgress> {
  for (const [index, uri] of uris.entries()) {
    let name = '';
    try {
      name = await documents.resolveName(uri);
      yield { index, name, status: 'copying' };
      const path = await documents.copy({ name, uri });
      yield { index, name, status: 'saved', path };
    } catch {
      yield { index, name, status: 'failed' };
    }
  }
}
