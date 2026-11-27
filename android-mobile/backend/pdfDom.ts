import DOMMatrix from '@thednp/dommatrix'
// Text extraction uses no canvas, font rasterizer or native graphics dependency.
if(!(globalThis as any).DOMMatrix)(globalThis as any).DOMMatrix=DOMMatrix
