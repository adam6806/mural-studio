const engine = new Promise((resolve, reject) => {
  self.Module = {
    locateFile: name => `/vendor/finitecurve/${name}`,
    onRuntimeInitialized: () => resolve(self.Module),
    onAbort: () => reject(new Error('The Finitecurve engine could not start.')),
  };
  importScripts('/vendor/finitecurve/oneline.js');
});

self.onmessage = async ({ data }) => {
  let curve;
  try {
    const { OneLine } = await engine;
    curve = new OneLine();
    curve.setImage(new Uint8Array(data.png));
    curve.setOptions(JSON.stringify({ ...data.options, lineWidth: 2 }));
    curve.build();
    const error = curve.getError();
    if (error) throw new Error(error);
    self.postMessage({ svg: curve.getResult(), width: curve.getWidth(), height: curve.getHeight() });
  } catch (error) {
    self.postMessage({ error: error.message });
  } finally {
    curve?.delete();
  }
};
