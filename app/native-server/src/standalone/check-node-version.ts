/**
 * Node.js version gate.
 *
 * Imported first by the standalone entrypoint, so unsupported runtimes get a
 * readable message instead of an obscure module error.
 */
const MIN_NODE_MAJOR = 22;
const MIN_NODE_MINOR = 0;

const [major, minor] = process.versions.node.split('.').map((part) => Number.parseInt(part, 10));

if (major < MIN_NODE_MAJOR || (major === MIN_NODE_MAJOR && minor < MIN_NODE_MINOR)) {
  process.stderr.write(
    `[bridge] Node.js ${process.versions.node} is too old. ` +
      `This build needs Node.js >= ${MIN_NODE_MAJOR}.${MIN_NODE_MINOR}.\n` +
      `[bridge] Install a newer Node.js, or use a compiled binary build.\n`,
  );
  process.exit(1);
}

export const MIN_NODE_VERSION_LABEL = `${MIN_NODE_MAJOR}.${MIN_NODE_MINOR}`;
