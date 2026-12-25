// How much one server's live-editing rooms may hold, in one place: the room (room.ts), its engine (engine.ts) and the registry
// (rooms.ts) read these, and so do the tests. Conservative values, not measured under real load (docs/architecture/realtime-collab.md §13).
export const ROOM_LIMITS = {
  /** Most rooms one server keeps (each is a note's whole text in memory). */
  rooms: 200,
  /** Most open editors in one room. */
  members: 20,
  /** Most open editors one person has in one room (tabs and devices): one person cannot fill a room. */
  editorsPerPersonInRoom: 5,
  /** Most open editors one person has across all rooms: one account cannot take the server's rooms from everyone else. */
  editorsPerPerson: 30,
  /** Most requests of each kind a member may send in a second (a hint is dropped, typing is refused). */
  perSecond: { updates: 40, cursor: 15 },
  /** Most time one person's typing may take of the server's one thread in a second, in milliseconds, over all their editors and rooms: once it is
   *  spent their next batches (and joins) are refused until the second is over (longer after one request that alone took more than the share). The
   *  other limits bound one batch; this bounds many. Counted:
   *  reading a batch's changes, placing them, and encoding one frame and enqueuing it on all streams, joining, replay and cursors. */
  workMsPerSecond: 200,
  /** At most six colours at once; a seventh person shares one. */
  colours: 6,
  /** How many accepted updates a room keeps for clients that are a little behind. Beyond it a client rejoins. */
  keptUpdates: 2000,
  /** And at most this many inserted characters across those kept updates (one whole note at its largest, NODE_MARKDOWN_MAX):
   *  repeated large pastes trim the oldest sooner, so a room's memory stays near two copies of the note, not thousands. */
  keptChars: 2_000_000,
  /** What one section of a change weighs in that budget, in characters: a change is kept as its sections, whatever it inserts, so a change of many
   *  sections that inserts nothing still fills the budget. */
  charsPerSection: 8,
  /** Most sections the changes of one batch may have together, as sent and as placed (a replace-all of thousands of matches is beyond it: the editor
   *  saves that the ordinary way). Everything done with an accepted batch costs its sections: applying it, keeping it, adding it to what is not stored yet. */
  batchSections: 5_000,
  /** And what applying the batch costs, in characters: for every place a change touches, the length of the lines there (a change inside a line
   *  rewrites the line) and of what it inserts. A note with a very long line takes few changes to that line in one batch; a paste is one place. */
  batchLineChars: 20_000_000,
  /** Most times one person may join rooms in ten seconds (joining hands over the whole text). */
  joinsPerTenSeconds: 20,
  /** Opening a stream can replay retained edits. Count separately so each join can still open its first stream. */
  streamsPerTenSeconds: 20,
  /** A slow stream reconnects rather than holding an unbounded queue of updates. */
  queuedBytesPerStream: 16 * 1024 * 1024,
  queuedFramesPerStream: 256,
  /** Most sections one stretch of not-yet-stored typing is kept as: past it the next typing starts a new stretch and the room stores at once
   *  (adding a batch to a stretch costs the stretch's sections). */
  segmentSections: 10_000,
  /** Most sections the room holds that are not stored yet, over all stretches: past it typing waits for the store (answered as too far behind). */
  pendingSections: 100_000,
  /** Most work one batch may ask of the room: its changes times the updates accepted since the version it was made against (each pair is one
   *  mapping, done at once on the server's one thread). A batch beyond it is answered as one too far behind: the editor rejoins from the room's text. */
  rebasePairs: 20_000,
  /** And the same work counted as it is done, in sections: moving one change over another costs the sections of both (and a moved change may have
   *  more than it came with). A batch past this is given up, none of it placed, and answered as one too far behind. */
  rebaseSections: 1_000_000,
  /** Engine B: the most one batch may make the merge walk (runs and steps looked at, @onden/markdown/replay). A batch past it is taken back at
   *  the cost of what it did, so this, and the replay that may follow an accepted one (REPLICA_LIMITS.replay), bound a request. */
  batchWork: 1_000_000,
  /** The largest request body the channel reads, in bytes: a batch of typing. A paste larger than this (about 1.4 million Latin letters, about half a
   *  million CJK characters; a note may hold more) is refused, and the editor saves it the ordinary way. */
  requestBytes: 1_500_000,
} as const;
