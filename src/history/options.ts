// Keep terminal and chat lookup separate from collection: lookup never
// takes a connection option or falls back to opening an SSH connection.
export const lookupStrings=['since','until','role','source','project','offset'] as const;
export const historyFlags=[...lookupStrings,'limit','harness','session','include-internal'];
