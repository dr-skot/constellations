// The identify screen's hard answer mode: name the constellation by stepping through
// prefixes instead of typing, so a phone keyboard never covers the figure.
//
// A prefix is always a canonical-case slice of a real name ("C", "Ca", "Can"), which is
// what lets every step be a plain startsWith over the names.

// What the picker offers at `prefix`: the matching names once there are few enough to
// show, otherwise one key per distinct next character. The empty prefix always shows
// keys, so a name that is alone under its first letter still ends on a name button.
function letterPickerStep(names, prefix, max = 6) {
  const pool = names.filter(n => n.startsWith(prefix));
  if (prefix && pool.length <= max) return { names: pool };
  return { keys: [...new Set(pool.map(n => n.slice(0, prefix.length + 1)))] };
}

// The prefix after typing `ch` on a keyboard, in the matching name's own case, or null
// when no name continues that way.
function extendLetterPrefix(names, prefix, ch) {
  const want = (prefix + ch).toLowerCase();
  const hit = names.find(n => n.toLowerCase().startsWith(want));
  return hit ? hit.slice(0, want.length) : null;
}
