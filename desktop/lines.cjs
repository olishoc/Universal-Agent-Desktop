// Newline-delimited JSON over a pipe. Only new bytes are scanned: rescanning a growing buffer made
// one large session cost seconds of main-process time.
function lineReader(onLine) {
  let parts = [];
  return {
    push(chunk) {
      let from = 0,
        i;
      while ((i = chunk.indexOf("\n", from)) !== -1) {
        parts.push(chunk.slice(from, i));
        const line = (parts.length === 1 ? parts[0] : parts.join("")).replace(
          /\r$/,
          "",
        );
        parts = [];
        from = i + 1;
        if (line) onLine(line);
      }
      if (from < chunk.length) parts.push(from ? chunk.slice(from) : chunk);
    },
    end() {
      const line = parts.join("").replace(/\r$/, "");
      parts = [];
      if (line) onLine(line);
      return line;
    },
  };
}
module.exports = { lineReader };
