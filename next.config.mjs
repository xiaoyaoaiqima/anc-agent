const platform = `${process.platform}-${process.arch}`;

export default {
  poweredByHeader: false,
  outputFileTracingIncludes: {
    '/api/\\[\\[...path\\]\\]': [
      `./node_modules/sqlite-vec-${platform}/**/*`,
      './node_modules/pdfjs-dist/cmaps/**/*',
      './node_modules/pdfjs-dist/standard_fonts/**/*',
      './node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs',
      './node_modules/onnxruntime-common/**/*',
      './node_modules/onnxruntime-node/package.json',
      './node_modules/onnxruntime-node/dist/**/*.js',
      `./node_modules/onnxruntime-node/bin/napi-v6/${process.platform}/${process.arch}/*`,
      './fixtures/**/*',
    ],
  },
};
