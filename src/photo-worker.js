// Decodes and shrinks photos off the main thread, so a scene change never freezes the animation.
// Message in: { id, blob, max }; out: { id, image, size } with the ImageBitmap transferred, or { id, error }.
self.onmessage = async ({ data: { id, blob, max } }) => {
  try {
    let bmp = await createImageBitmap(blob); // turned upright from the photo's EXIF orientation
    const size = `${bmp.width}×${bmp.height}`;
    const scale = max / Math.max(bmp.width, bmp.height);
    if (scale < 1) {
      const small = await createImageBitmap(bmp, {
        resizeWidth: Math.round(bmp.width * scale), resizeHeight: Math.round(bmp.height * scale), resizeQuality: 'high',
      });
      bmp.close();
      bmp = small;
    }
    self.postMessage({ id, image: bmp, size }, [bmp]);
  } catch (err) {
    self.postMessage({ id, error: err.message || String(err) });
  }
};
