-- 302: one node-local table for the exchange between the owner's own devices: what each label carried LATER than a device joined was realigned with, and which
-- rows the other node had that this one did not (docs/architecture/proposals/own-node-transport-2026-11-22.md §2.11 last part, N3 of §4.3, row 5 of §6).
-- Adds only: one table, empty. No existing row is read, changed or deleted.
--
-- WHY. A version that adds a table to the labels a change bundle carries (spine/stampedMerge/dbUnits.ts UNIT_SOURCES) after a device joined finds that table's rows
-- on both nodes with genesis stamps only (each node's migration gave them), and genesis stamps never travel by themselves. The centre therefore realigns that label
-- once with each device whose snapshot did not carry it (sync_peers.served_labels, migration 299): one bundle each way carrying every row of the label
-- (spine/stampedBundle.ts realignedLabels; services/labelRealign.ts). A row only the other node had is made here by it, and so is listed here for the owner.
--
-- WHAT THIS ADDS
--   sync_labels   one row per (workspace, label, the node it was realigned with), written by the node that TOOK a realigning bundle, in the transaction after the take:
--                   realigned_at  when this node last took that label whole from that node
--                   extra_rows    the row keys of that label the other node had and this one did not, made here by the realign (a union over retries: a realign
--                                 taken again finds them here and adds none). A row deleted on one node before the label was carried, and still on the other,
--                                 comes back this way (§2.11 「已知的後果」): this list is where the owner sees it.
--                 On the centre the label also joins the device's served_labels (services/peerExchange.ts): from then A3 asks it, and it is not realigned again.
--
-- WHY NODE-LOCAL: what a node took from which other node, as row keys of its own database; it travels in no snapshot or bundle (spine/syncClasses.json).
--
-- Rolling back: restore the pre-upgrade backup (migrations only go forward). In place, nothing depends on it but this version's code:
--   DROP TABLE IF EXISTS sync_labels;
-- drill: no allowance needed. This migration writes no row of any table the drill compares.
--
-- Read-only preview for the production database (SELECT only; counts only; expected 0: no label has been carried after a device joined):
--   SELECT 'devices whose snapshot carried fewer labels than this version (each is realigned once)' AS part, count(*) AS rows FROM sync_peers WHERE peer_role = 'device' AND served_labels IS NOT NULL;
CREATE TABLE IF NOT EXISTS sync_labels (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  label text NOT NULL,
  peer_node text NOT NULL,
  realigned_at timestamptz NOT NULL DEFAULT now(),
  extra_rows text[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (workspace_id, label, peer_node)
);
