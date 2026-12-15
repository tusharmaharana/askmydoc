// The worker entry for pdf.js; pdf-view.tsx starts it with `new Worker(new URL(...))` so the
// bundler emits it as a file of this app and pdf.js never fetches a worker from elsewhere.
import 'pdfjs-dist/build/pdf.worker.min.mjs';
