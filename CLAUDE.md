@AGENTS.md

## Shell / environment

- **Always run commands through WSL (Debian), never PowerShell.** Use `wsl -d Debian -- bash -lc '<cmd>'`
  (or the Bash tool inside WSL). This avoids problems with binary dependencies (node_modules, native
  addons) and CRLF/LF line-break issues on files in the WSL filesystem.
- The repo lives at `~/repos/wiim2mqtt` inside WSL; mqtt-interfaces-core, lgtv2mqtt, lgsb2mqtt and
  cul2mqtt are siblings under `~/repos/` (`file:../mqtt-interfaces-core` in package.json to develop
  against an unreleased core; `deploy.sh` ships it as a tarball).

## Project docs

- See ROADMAP.md for analysis, the implementation spec (§3), decisions (W-n) and open questions;
  the fleet-wide plan lives in the mqtt-interfaces master roadmap and ../lgsb2mqtt/ROADMAP.md.
- `prior-art/` holds the Node-RED flows and the upnp-sub-mqtt fork this adapter replaced; read-only.
