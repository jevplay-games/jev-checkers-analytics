# Reports, the Jev log and Jagged evidence

Reports read what the server already stores. They add no table, column, model call or background job.

## Who is counted

| View | Games | Who may see it |
|---|---|---|
| My record, Matches | Every server match the session or account owns, any status | Its owner |
| World | Verified, eligible ranked games of enabled accounts: the leaderboard's population | Any session |
| This Discord server / channel | The same games, started from that server or channel | A signed-in player with a `/play typecheckers` launch from there in the last 15 minutes |
| Practice on this device | The last five finished practice games in this browser | This browser. Never added to a total |

A win, draw or loss needs a finished, verified match. Games in progress and no-contests are counted as games and left out of every rate. My record places a game by its start time, the other views by its finish time. Trends use UTC days (up to 30 days), weeks starting Monday, or months for all time. Empty periods are left out.

`Score` is `(wins + draws / 2) / finished games`. `Balanced score` is the leaderboard's own measure and needs a game with each colour.

Other players appear as a name and results, by week at the finest. Opening moves, playing time and places are shown only in My record. The app stores no Discord names for servers or channels, so an owner sees the last four digits of the ID.

## Decision figures across games

These come from the newest 100 games in the filter; the page says how many of how many. World, server and channel figures wait until the sample has at least five games by three different players.

| Figure | Meaning |
|---|---|
| Certainty | The mean `confidence` of Jev's Score answers in a decision, then the mean over decisions. Noul (trap) answers carry no confidence. Not a chance of winning |
| Changed the search's choice | The played move differs from the search's own first choice |
| Search points given up | The best search score among the compared moves minus the played move's. Heuristic units, not a proven loss |
| Lead over the second move | The played move's total minus the next total |
| Calls that failed | Attempts recorded on turns and failures. Attempts no turn used are in the match's Jev log |

A figure with no recorded values is `—`. The number in brackets is how many decisions recorded it.

## The Jev log

One row per recorded event, and one page per turn: the position before the turn, legal moves, the moves compared with search score, Jev adjustment and total, every question and answer, timing, attempts, and the game result.

- **Jev rates moves; it does not name one.** The app adds the ratings to its own search score and plays the highest total. The log shows the combined proposal, the move Jev's ratings alone put first, and the search's own choice, so a bad move is not pinned on Jev when the search chose it.
- **Forced** moves (one legal move, or an immediate win) and **local** moves involve no Jev call and are labeled so.
- **Order shown** comes from the stored request. If that is missing, the order is rebuilt from the recorded search scores and used only when every recorded answer fits it.
- **Question wording** is used only when the stored request still matches the hash sealed in the match record.
- **Missing data** is named on the turn. Records from before a field existed stay readable. No reasoning is shown, because Jev returns none.
- **Calls no turn used** lists provider work that was cut off or arrived after its turn was taken over.

## Jagged evidence

For one of Jev's decisions in a game the server recorded, a player can choose the move Jev should have played and say why. *Flag on this device* keeps that in `localStorage` (`jev-typecheckers-flags`, newest 200). *Review evidence file* asks the server to build the file and shows all of it. *Download JSON* saves it. Nothing is sent to TypeSafe or anyone else, and the server keeps no copy.

The file (`schema: jevplay.jagged-evidence`, `schemaVersion: 1`, `label: Jagged`) holds the played and expected moves, the reason, the position, the compared moves with features and search lines, questions, answers, model and profile versions, timing, attempts, token counts, the decision time to the minute, the game result, what is missing, and what the figures do not prove. `reference` is a one-way hash, so the same decision always gets the same reference and no match can be found from it.

It never holds a name, account, session, Discord server, channel or user, match or event ID, network address, credential, or any stored field that `server/evidence.js` does not name. `tests/fixtures/jagged-evidence-shape.json` pins the exact fields: adding one fails the tests until it is added there too. In the typed reason, links, e-mail addresses, phone and long ID numbers, handles, keys and the player's display name are replaced with `[removed]`. That clean-up is a safety net and can miss something, which is why the whole file is shown first.

Imported files and practice games cannot become evidence: the server cannot vouch for them.
