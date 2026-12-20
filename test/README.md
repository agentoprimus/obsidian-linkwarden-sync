# Tests
`npm test` runs the unit tests. The live test runs when a Linkwarden server is reachable:

    LW_URL=http://127.0.0.1:8092 LW_TOKEN=<access token> npm test

The server needs at least one link, and one link with a highlight.
