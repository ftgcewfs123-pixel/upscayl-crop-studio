const chunks = [
  "\r10.00%",
  "\r40.00%",
  "\r90.00%\n",
  "Resizing image according to output scale\n",
];
let index = 0;
function next() {
  if (index >= chunks.length) {
    process.exit(0);
    return;
  }
  process.stderr.write(chunks[index]);
  index += 1;
  setTimeout(next, 40);
}
next();
