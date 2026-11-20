## 1. Build

- [x] 1.1 Add `src/fork/instructions.ts` with the text of design decision 2 and its test; append the lines in `buildDefaultInstructions`; extend `src/mcp/defaultInstructions.test.ts` as the program design says

## 2. Check on a running server

- [x] 2.1 Connect a client to a server in normal and in read-only mode; record the instructions it receives
  - Checked 2026-11-20 with `librarian/show_instructions.py`: a normal server sends upstream's lines, the fork's earlier lines and the five new ones (326 words); a read-only server sends the first four new lines and no `refresh_version` (280 words). The status values are written without backticks, because the test of the sent instructions treats every backticked word with an underscore as a tool name.
