/**
 * Write a JSON file without ever leaving a half-written one behind.
 *
 * These files are symlinked onto the Fly volume, and the write has to resolve
 * the link first: renaming onto the link itself would replace it with a regular
 * file and quietly stop persisting anything across deploys. Writing beside the
 * target and renaming means a process that dies mid-write leaves either the old
 * file or the new one, never a truncated one.
 */

const fs = require("fs");
const path = require("path");
const stateStore = require("./stateStore");
const stateIO = require("./stateIO");
const cycleCache = require("./cycleCache");
const stateFiles = require("./stateFiles");

/** The file the bytes really belong to, following a symlink if there is one. */
function realTarget(file) {
  try {
    return fs.realpathSync(file);
  } catch {
    try {
      return path.resolve(path.dirname(file), fs.readlinkSync(file));
    } catch {
      return file;
    }
  }
}

function writeJson(file, value, indent = 2, opts = {}) {
  const target = realTarget(file);
  const text = JSON.stringify(value, null, indent);

  // A save that changes nothing must not touch the volume. On a host where the
  // state folder is network storage — metered per operation, not per byte — a
  // watcher rewriting alerts.json and state.json every ten seconds is a lot of
  // traffic for two identical files. One read to find that out is cheaper than
  // a write, a rename and the block-sized transfer both of them cost.
  //
  // `compare: false` is for a caller whose value cannot repeat itself: a beat
  // stamped with the current millisecond, a counter bumped on every call. The
  // comparison read there could only ever come back different, so it was one
  // metered operation per save buying nothing. The skip is worth keeping
  // everywhere it can fire — the counter at /api/state-io shows it firing — so
  // it is turned off per caller, not removed.
  if (opts.compare !== false) {
    try {
      if (fs.readFileSync(target, "utf-8") === text) {
        stateIO.noteSkip(target);
        return false;
      }
    } catch {
      // No file yet, or unreadable: write it.
    }
  }

  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, "utf-8");
  fs.renameSync(tmp, target);
  // On a host with an ephemeral disk the local file is a cache: the copy that
  // has to survive a restart is the one sent out here. A no-op when the state
  // store is switched off.
  stateStore.persist(path.basename(target), value);
  // One of the bundled ledgers just changed. Its new text is held for the rest
  // of this run (so a reader never sees the older copy, and never re-reads a
  // file to find that out) and the bundle is rewritten on the next refresh.
  stateFiles.noteWrite(path.basename(target), text);
  // Any reader in this same watch cycle must see what was just saved, not the
  // copy it read before the save.
  cycleCache.drop(path.basename(target));
  return true;
}

module.exports = { writeJson, realTarget };
