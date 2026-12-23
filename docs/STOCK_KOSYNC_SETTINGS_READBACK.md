# Stock CrossPoint: what “KOSync configured” means

A successful settings POST is not a receipt for each setting. In the 1.7.5 candidate
the **progress setup** action checks that the reader exposes its matching and sync
behavior enums *before* requesting a key; after the POST it requires a fresh read
of the selected endpoint, username, binary match mode and requested behavior.
A partial write, missing field or failed readback is not a success. No automatic
retry, second key mint, or automatic credential rollback is attempted.

The old server and username must both be visible strings (a genuinely blank
string is distinct from a missing field). The reader must explicitly report
a stored password after writing and report it cleared after restoration. The
only evidence used is the masked boolean, never the password itself. Missing
or contradictory evidence is a reason to keep the backup.

The JS can independently test the *issued* key against that endpoint, not the
masked password stored by the reader. A key rotation deliberately preserves
user-selected match/behavior; the status row flags a nonstandard configuration
rather than changing those preferences. The restore button verifies the readable
prior settings before discarding their on-device backup. Passwords are never
backed up and must be re-entered when restoring. Old readers unable to expose
the required settings need manual configuration. Key minting can invalidate the
old credential even if a subsequent write/readback fails.

## Reader acceptance (not covered by host tests)

On a supported stock reader, test a new setup and restore from a non-YBX server,
including an absent backup file and restoring a masked password manually. Open
a known YBX-issued EPUB and explicitly run **Sync Progress**. The stock 2.0.0
[guide](https://github.com/crosspoint-reader/crosspoint-reader/blob/42d58daa/USER_GUIDE.md#syncing-while-reading)
distinguishes a manually triggered sync from the decision it makes afterwards.
Do not infer automatic transmission when a book closes or a device sleeps.
Verify the actual resulting location for the same edition on another client.
A reading session with basis points alone is not a text anchor or proof of
provider acceptance; this plugin patch does not change any book or position.
