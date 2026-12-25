# Local prize research in Guild Doctor

Use **Prizes → Choose projects** to volunteer through the [Guild dashboard](https://clanksmith.com/guild/dashboard#prizes). You can join Rule 30, Vesuvius Challenge or Skunkworks without running a local board. Each project allows one unpaid private plan within your existing work limits. Drafting can use agent credits.

## Optional local board

Open **Prizes** to read the saved First Letters and Rule 30 plans from Prize Atlas on this computer. The board must be running at [127.0.0.1 on port 8792](http://127.0.0.1:8792/#board). If you run the separate local Atlas project, start it with `./boardctl start` from its directory. The First Letters reports use the separate local research dashboard on port 8791.

Doctor checks for the board on your first visit to the tab. Once connected, it refreshes every 30 seconds while the tab is visible. If the board is unavailable, select **Check for board** to reconnect. **Check now** refreshes the plans on this tab. An unavailable board clears the displayed plans and leaves regular Guild monitoring alone.

- **Review task** shows the goal, next task, outstanding milestones and up to three recent updates. Milestones measure the saved plan only. A completed milestone does not establish a verified result or a prize win.
- **Mark reviewed** saves a fingerprint of that task on this computer. It can be undone. A change in the displayed plan or evidence reopens the review. Updates to unrelated plans leave the review intact.
- **Open plan** visits the local editor. **Open report** opens the latest supported local report when one is available.

Doctor only reads the local board. This view cannot start workers, spend credits, import Fair Game offers, publish research or submit a prize entry. Only the two supported plans reach the window. The application keeps no copy of plan text in preferences or history.

Run `npm test` in this directory for the desktop and adapter tests. The Electron window test uses a disposable profile and synthetic data. The real board can stay open throughout.
