// ADR 0061: the bytes of an array go when the last one that needs it says so. Left to the garbage collector, the page of a
// quiet scene keeps them for minutes. An engine without `ArrayBuffer.transfer` does wait for it: the scene is the same.

const uses = new WeakMap<ArrayBufferLike, number>();

/** One more needs the bytes under this array: they stay until each one has called `freeBuffer`. */
export function holdBuffer({ buffer }: ArrayBufferView): void {
  uses.set(buffer, (uses.get(buffer) ?? 0) + 1);
}

export function freeBuffer({ buffer }: ArrayBufferView): void {
  const left = (uses.get(buffer) ?? 1) - 1;
  uses.set(buffer, left);
  if (left > 0 || !buffer.byteLength) return;
  (buffer as { transfer?(length: number): unknown }).transfer?.(0); // the old one is left empty and its memory goes at once
}
