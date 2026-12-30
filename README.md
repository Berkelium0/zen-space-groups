# Space Groups for Zen

I use Zen for both work and personal browsing, and spaces keep it all organized.
As my work got more involved I needed more spaces, but I already had plenty and
no time to reorganize them. What I wanted was a work set and a personal set I can
switch between: the personal spaces stay out of the way while I work, but they're
one shortcut away when I need them.

So this mod lets you put spaces into groups (for example **Work** and
**Personal**) and show one group at a time. In Work mode your personal spaces
disappear from the space bar, the space menus, and keyboard, scroll and swipe
switching. "All spaces" shows everything, as Zen normally does. Spaces without a
group show in every mode, so nothing disappears until you put it in a group.

| All spaces | Only Work | Only Personal |
|---|---|---|
| ![All spaces](screenshots/all.png) | ![Work mode](screenshots/work.png) | ![Personal mode](screenshots/personal.png) |

![Space context menu](screenshots/menu.png)
![Space group submenu](screenshots/space-group-menu.png)
![Show space group submenu](screenshots/show-space-group-menu.png)

> This is a proof of concept for a feature I'd like to see in Zen itself.

## Use

- **Put a space in a group:** right-click the space → **Space group** → pick a group.
- **Switch mode:** right-click any space → **Show space group** → *All spaces* / *Only Work* / …,
  or press **Ctrl+Alt+G** (Ctrl+Option+G on macOS) to cycle through the modes.
- **Manage groups:** **Show space group** → *New / Rename / Delete group…*.
  Deleting a group keeps its spaces; they just become ungrouped.
- A new space created while a group mode is on joins that group.
- Each mode remembers the last space you used in it.
- Grouped spaces get a colored line above their icon; neighbouring spaces of the
  same group share one line. Ungrouped spaces have none. Hover an icon to see its group.
- Putting a space in a group moves it next to the rest of that group.
  **Show space group → Sort spaces by group** tidies everything at once.
- Change a group's color: right-click one of its spaces → **Space group** → **Color of "…"**.

The mode applies to every window of the profile.

## What it does not do

- It does **not** separate cookies, logins or history. Use a different container
  per space for logins, or separate profiles for full separation.
- Tabs in hidden spaces keep running. They are hidden, not unloaded or locked.
- The space results in the address bar ("Focus on space") still list every space.

## Install

Zen mods are CSS only, so this needs a JavaScript loader. I use
[fx-autoconfig](https://github.com/MrOtherGuy/fx-autoconfig):

1. From fx-autoconfig's `program/` folder, copy `config.js` and the `defaults/`
   folder into Zen's install folder. On macOS that is
   `/Applications/Zen.app/Contents/Resources/` (right-click Zen.app → Show Package
   Contents). Finder works; Terminal needs the "App Management" permission.
2. From fx-autoconfig's `profile/chrome/` folder, copy `utils/` into your Zen
   profile's `chrome/` folder (`about:support` → Profile Folder → Open).
3. Put `space-groups.uc.js` into `<profile>/chrome/JS/`.
4. `about:support` → **Clear startup cache…** (this restarts Zen).

Zen updates replace the install folder, so after an update repeat step 1. Your
groups and settings are kept.

## Settings it stores

All in prefs, per profile (see `about:config`, search `zen.mods.space-groups`):

| Pref | Meaning |
|---|---|
| `zen.mods.space-groups.groups` | JSON list of group names |
| `zen.mods.space-groups.assignments` | JSON `{ spaceId: groupName }` |
| `zen.mods.space-groups.active` | Current mode, empty = all spaces |
| `zen.mods.space-groups.last-space` | JSON `{ groupName: spaceId }` |
| `zen.mods.space-groups.colors` | JSON `{ groupName: "#rrggbb" }` (unset = palette default) |

To reset, reset those prefs in `about:config`.

## Compatibility

Tested on Zen 1.28b (macOS). It patches these `gZenWorkspaces` methods:
`changeWorkspaceShortcut`, `shortcutSwitchTo`, `_organizeWorkspaceStripLocations`,
`createAndSaveWorkspace`, `changeWorkspace`. If a Zen update renames them,
the mod logs an error to the Browser Console and leaves Zen alone.

## License

[MPL-2.0](LICENSE), the same license as Zen.
