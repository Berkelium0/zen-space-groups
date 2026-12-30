// ==UserScript==
// @name           Space Groups
// @description    Put Zen spaces into groups (e.g. Work, Personal) and show one group at a time.
// @include        main
// @ignorecache
// ==/UserScript==

/*
 * Space Groups for Zen Browser.
 *
 * Each space can belong to one group. A "mode" decides which spaces are shown:
 * "All spaces" shows everything; a group mode shows the spaces in that group
 * plus the spaces that have no group. Hidden spaces disappear from the space
 * icons, the space menus, keyboard/scroll/swipe switching and the
 * switch animation. Their tabs are untouched; switch back to see them.
 *
 * State lives in prefs (per profile), so every window follows the same mode:
 *   zen.mods.space-groups.groups       JSON array of group names
 *   zen.mods.space-groups.assignments  JSON object { spaceUuid: groupName }
 *   zen.mods.space-groups.active       active group name, "" = all spaces
 *   zen.mods.space-groups.last-space   JSON object { groupName: spaceUuid }
 *
 * Tested on Zen 1.28b. It patches these gZenWorkspaces methods:
 * changeWorkspaceShortcut, shortcutSwitchTo, _organizeWorkspaceStripLocations,
 * createAndSaveWorkspace and changeWorkspace. It never filters getWorkspaces()
 * for longer than one synchronous call, so Zen's own saving and syncing always
 * see every space.
 */

(() => {
  "use strict";

  const PREF_BRANCH = "zen.mods.space-groups.";
  const PREF_GROUPS = PREF_BRANCH + "groups";
  const PREF_ASSIGNMENTS = PREF_BRANCH + "assignments";
  const PREF_ACTIVE = PREF_BRANCH + "active";
  const PREF_LAST_SPACE = PREF_BRANCH + "last-space";
  const PREF_COLORS = PREF_BRANCH + "colors";
  const DEFAULT_GROUPS = ["Work", "Personal"];
  const PALETTE = [
    ["Blue", "#4f8cff"],
    ["Orange", "#ff9f43"],
    ["Green", "#34c759"],
    ["Pink", "#ff5fa2"],
    ["Purple", "#a66cff"],
    ["Teal", "#20c3b0"],
    ["Yellow", "#f5c542"],
    ["Red", "#ff5f56"],
  ];
  const ALL = "";
  const ID = "zsg";

  // ---------------------------------------------------------------------------
  // Storage
  // ---------------------------------------------------------------------------

  function readJSON(pref, fallback) {
    try {
      const raw = Services.prefs.getStringPref(pref, "");
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      console.warn(`[Space Groups] Ignoring unreadable pref ${pref}`, e);
      return fallback;
    }
  }

  function writeJSON(pref, value) {
    Services.prefs.setStringPref(pref, JSON.stringify(value));
  }

  function isPlainObject(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
  }

  const store = {
    get groups() {
      const groups = readJSON(PREF_GROUPS, null);
      if (!Array.isArray(groups)) {
        return [...DEFAULT_GROUPS];
      }
      return groups.filter(g => typeof g === "string" && g.trim());
    },
    set groups(value) {
      writeJSON(PREF_GROUPS, value);
    },
    get assignments() {
      const value = readJSON(PREF_ASSIGNMENTS, {});
      return isPlainObject(value) ? value : {};
    },
    set assignments(value) {
      writeJSON(PREF_ASSIGNMENTS, value);
    },
    get active() {
      const active = Services.prefs.getStringPref(PREF_ACTIVE, ALL);
      return this.groups.includes(active) ? active : ALL;
    },
    set active(value) {
      Services.prefs.setStringPref(PREF_ACTIVE, value || ALL);
    },
    get lastSpace() {
      const value = readJSON(PREF_LAST_SPACE, {});
      return isPlainObject(value) ? value : {};
    },
    set lastSpace(value) {
      writeJSON(PREF_LAST_SPACE, value);
    },
    get colors() {
      const value = readJSON(PREF_COLORS, {});
      return isPlainObject(value) ? value : {};
    },
    set colors(value) {
      writeJSON(PREF_COLORS, value);
    },
  };

  function colorOf(group) {
    const stored = store.colors[group];
    if (typeof stored === "string" && /^#[0-9a-f]{3,8}$/i.test(stored)) {
      return stored;
    }
    const index = Math.max(0, store.groups.indexOf(group));
    return PALETTE[index % PALETTE.length][1];
  }

  // ---------------------------------------------------------------------------
  // Per-window controller
  // ---------------------------------------------------------------------------

  class SpaceGroups {
    #ws;
    #style = null;
    #modeQueue = Promise.resolve();
    #prefObserver = null;

    constructor(ws) {
      this.#ws = ws;
    }

    get #enabled() {
      return this.#ws.workspaceEnabled && !this.#ws.privateWindowOrDisabled;
    }

    // --- Queries -------------------------------------------------------------

    groupOf(uuid) {
      const group = store.assignments[uuid];
      return group && store.groups.includes(group) ? group : ALL;
    }

    isVisible(space, mode = store.active) {
      if (!space || mode === ALL) {
        return true;
      }
      const group = this.groupOf(space.uuid);
      return group === ALL || group === mode;
    }

    visibleSpaces(mode = store.active) {
      return this.#ws.getWorkspaces().filter(s => this.isVisible(s, mode));
    }

    // --- Changes -------------------------------------------------------------

    assign(uuid, group) {
      const assignments = store.assignments;
      if (group) {
        assignments[uuid] = group;
      } else {
        delete assignments[uuid];
      }
      store.assignments = assignments;
      if (group) {
        this.#placeWithGroup(uuid, group).catch(e =>
          console.error("[Space Groups] Could not move space to its group", e)
        );
      }
    }

    // Moves a space right after the last other space of its group, so each
    // group sits together in the space bar.
    async #placeWithGroup(uuid, group) {
      const all = this.#ws.getWorkspaces();
      const current = all.findIndex(s => s.uuid === uuid);
      if (current === -1) {
        return;
      }
      let last = -1;
      all
        .filter(s => s.uuid !== uuid)
        .forEach((s, i) => {
          if (this.groupOf(s.uuid) === group) {
            last = i;
          }
        });
      if (last !== -1 && last + 1 !== current) {
        await this.#ws.reorderWorkspace(uuid, last + 1);
      }
    }

    // Orders all spaces as: each group in turn (in group order), then the
    // ungrouped ones. Keeps the existing order inside each block.
    async sortByGroup() {
      const groups = store.groups;
      const rank = space => {
        const group = this.groupOf(space.uuid);
        return group ? groups.indexOf(group) : groups.length;
      };
      const desired = this.#ws
        .getWorkspaces()
        .map((space, index) => ({ space, index }))
        .sort((a, b) => rank(a.space) - rank(b.space) || a.index - b.index)
        .map(entry => entry.space.uuid);
      for (let i = 0; i < desired.length; i++) {
        const current = this.#ws.getWorkspaces().findIndex(s => s.uuid === desired[i]);
        if (current !== -1 && current !== i) {
          await this.#ws.reorderWorkspace(desired[i], i);
        }
      }
    }

    setColor(group, color) {
      const colors = store.colors;
      colors[group] = color;
      store.colors = colors;
    }

    setMode(mode) {
      if (mode !== ALL && !store.groups.includes(mode)) {
        return;
      }
      if (mode !== ALL && !this.visibleSpaces(mode).length) {
        Services.prompt.alert(
          window,
          "Space Groups",
          `No spaces would be shown in "${mode}". Right-click a space and use ` +
            `"Space group" to add one first.`
        );
        return;
      }
      store.active = mode;
    }

    cycleMode() {
      const modes = [ALL, ...store.groups].filter(
        m => m === ALL || this.visibleSpaces(m).length
      );
      const index = modes.indexOf(store.active);
      this.setMode(modes[(index + 1) % modes.length]);
    }

    createGroup() {
      const input = { value: "" };
      const ok = Services.prompt.prompt(
        window,
        "New space group",
        "Name of the new group:",
        input,
        null,
        { value: false }
      );
      const name = input.value?.trim();
      if (!ok || !name) {
        return null;
      }
      const groups = store.groups;
      if (groups.includes(name)) {
        Services.prompt.alert(window, "Space Groups", `"${name}" already exists.`);
        return null;
      }
      store.groups = [...groups, name];
      return name;
    }

    #pickGroup(title, text) {
      const groups = store.groups;
      if (!groups.length) {
        return null;
      }
      const selected = { value: 0 };
      const ok = Services.prompt.select(window, title, text, groups, selected);
      return ok ? groups[selected.value] : null;
    }

    renameGroup() {
      const oldName = this.#pickGroup("Rename space group", "Group to rename:");
      if (!oldName) {
        return;
      }
      const input = { value: oldName };
      const ok = Services.prompt.prompt(
        window,
        "Rename space group",
        `New name for "${oldName}":`,
        input,
        null,
        { value: false }
      );
      const newName = input.value?.trim();
      if (!ok || !newName || newName === oldName) {
        return;
      }
      const groups = store.groups;
      if (groups.includes(newName)) {
        Services.prompt.alert(window, "Space Groups", `"${newName}" already exists.`);
        return;
      }
      const assignments = store.assignments;
      for (const [uuid, group] of Object.entries(assignments)) {
        if (group === oldName) {
          assignments[uuid] = newName;
        }
      }
      const lastSpace = store.lastSpace;
      if (oldName in lastSpace) {
        lastSpace[newName] = lastSpace[oldName];
        delete lastSpace[oldName];
      }
      const colors = store.colors;
      // Pin the color so the group keeps it under its new name.
      colors[newName] = colorOf(oldName);
      delete colors[oldName];
      const wasActive = store.active === oldName;
      // Write assignments before groups so no window sees the new group name
      // without its spaces.
      store.assignments = assignments;
      store.lastSpace = lastSpace;
      store.colors = colors;
      store.groups = groups.map(g => (g === oldName ? newName : g));
      if (wasActive) {
        store.active = newName;
      }
    }

    deleteGroup() {
      const name = this.#pickGroup(
        "Delete space group",
        "Group to delete. Its spaces are kept and become ungrouped, so they show in every mode:"
      );
      if (!name) {
        return;
      }
      const assignments = store.assignments;
      for (const [uuid, group] of Object.entries(assignments)) {
        if (group === name) {
          delete assignments[uuid];
        }
      }
      const lastSpace = store.lastSpace;
      delete lastSpace[name];
      // Pin the remaining groups' colors so they don't shift when this
      // group's slot in the palette order disappears.
      const colors = {};
      for (const group of store.groups) {
        if (group !== name) {
          colors[group] = colorOf(group);
        }
      }
      if (store.active === name) {
        store.active = ALL;
      }
      store.assignments = assignments;
      store.lastSpace = lastSpace;
      store.colors = colors;
      store.groups = store.groups.filter(g => g !== name);
    }

    #rememberActiveSpace() {
      const active = this.#ws.getActiveWorkspaceFromCache();
      const mode = store.active;
      if (!active || !this.isVisible(active, mode)) {
        return;
      }
      const lastSpace = store.lastSpace;
      if (lastSpace[mode] !== active.uuid) {
        lastSpace[mode] = active.uuid;
        store.lastSpace = lastSpace;
      }
    }

    // --- Applying a mode -----------------------------------------------------

    #onStateChanged() {
      // Serialize: a quick double press of the shortcut must not run two
      // space switches at once.
      this.#modeQueue = this.#modeQueue
        .then(() => this.#applyState())
        .catch(e => console.error("[Space Groups] Failed to apply mode", e));
    }

    async #applyState() {
      if (!this.#enabled) {
        return;
      }
      const ws = this.#ws;
      const active = ws.getActiveWorkspaceFromCache();
      if (active && !this.isVisible(active)) {
        const target = this.#spaceToShow();
        if (target) {
          // Keep the current space drawn while it slides away, hide the rest.
          this.#updateStyle(active.uuid);
          await ws.changeWorkspace(target);
        }
      }
      this.#updateStyle();
      this.#decorateIcons();
      const current = ws.getActiveWorkspaceFromCache();
      if (current && !ws.isChangingWorkspace) {
        ws._organizeWorkspaceStripLocations(current, true);
      }
    }

    #spaceToShow() {
      const visible = this.visibleSpaces();
      const remembered = store.lastSpace[store.active];
      return visible.find(s => s.uuid === remembered) ?? visible[0] ?? null;
    }

    #updateStyle(keepVisibleUuid = null) {
      if (!this.#style) {
        this.#style = document.createElementNS(
          "http://www.w3.org/1999/xhtml",
          "style"
        );
        this.#style.id = `${ID}-dynamic-style`;
        document.documentElement.appendChild(this.#style);
      }
      const hidden = this.#ws
        .getWorkspaces()
        .filter(s => !this.isVisible(s) && s.uuid !== keepVisibleUuid)
        .map(s => CSS.escape(s.uuid));
      if (!hidden.length) {
        this.#style.textContent = "";
        return;
      }
      const rules = [];
      for (const uuid of hidden) {
        rules.push(
          `#zen-workspaces-button > toolbarbutton[zen-workspace-id="${uuid}"]`,
          `.zen-workspace-context-menu-item[zen-workspace-id="${uuid}"]`
        );
      }
      const spaceRules = hidden.map(uuid => `zen-workspace[id="${uuid}"]`);
      this.#style.textContent =
        `${rules.join(",\n")} { display: none !important; }\n` +
        `${spaceRules.join(",\n")} { visibility: hidden !important; }\n`;
    }

    // Marks each space icon with its group so CSS can draw the colored line.
    // Runs of neighbouring icons from the same group get one joined line.
    #decorateIcons() {
      const strip = document.getElementById("zen-workspaces-button");
      if (!strip) {
        return;
      }
      const buttons = [
        ...strip.querySelectorAll(":scope > toolbarbutton[zen-workspace-id]"),
      ];
      const shown = [];
      for (const button of buttons) {
        const space = this.#ws.getWorkspaceFromId(
          button.getAttribute("zen-workspace-id")
        );
        button.removeAttribute(`${ID}-group`);
        button.removeAttribute(`${ID}-run-start`);
        button.removeAttribute(`${ID}-run-end`);
        button.style.removeProperty(`--${ID}-color`);
        if (space && this.isVisible(space)) {
          shown.push({ button, space, group: this.groupOf(space.uuid) });
        }
      }
      shown.forEach(({ button, space, group }, i) => {
        // Zen sets the tooltip to the space name on every update; extend it.
        button.setAttribute(
          "tooltiptext",
          group ? `${space.name} — ${group}` : space.name
        );
        if (!group) {
          return;
        }
        button.setAttribute(`${ID}-group`, group);
        button.style.setProperty(`--${ID}-color`, colorOf(group));
        if (shown[i - 1]?.group !== group) {
          button.setAttribute(`${ID}-run-start`, "true");
        }
        if (shown[i + 1]?.group !== group) {
          button.setAttribute(`${ID}-run-end`, "true");
        }
      });
    }

    // --- Patches -------------------------------------------------------------

    #patch() {
      const ws = this.#ws;
      const self = this;
      const original = {
        changeWorkspaceShortcut: ws.changeWorkspaceShortcut,
        shortcutSwitchTo: ws.shortcutSwitchTo,
        organize: ws._organizeWorkspaceStripLocations,
        createAndSaveWorkspace: ws.createAndSaveWorkspace,
        changeWorkspace: ws.changeWorkspace,
      };
      for (const [name, fn] of Object.entries(original)) {
        if (typeof fn !== "function") {
          throw new Error(`gZenWorkspaces.${name} is missing; Zen changed.`);
        }
      }

      // Next/previous space: keyboard, scroll, swipe all end up here.
      ws.changeWorkspaceShortcut = async function (
        offset = 1,
        whileScrolling = false,
        disableWrap = false
      ) {
        if (store.active === ALL) {
          return original.changeWorkspaceShortcut.call(
            this,
            offset,
            whileScrolling,
            disableWrap
          );
        }
        const spaces = self.visibleSpaces();
        if (!spaces.length) {
          return null;
        }
        const activeUuid = this.getActiveWorkspace()?.uuid;
        const index = spaces.findIndex(s => s.uuid === activeUuid);
        let target;
        if (index === -1) {
          target = offset > 0 ? 0 : spaces.length - 1;
        } else if (this.shouldWrapAroundNavigation && !disableWrap) {
          target =
            (((index + offset) % spaces.length) + spaces.length) % spaces.length;
        } else {
          target = Math.max(0, Math.min(spaces.length - 1, index + offset));
        }
        return this.changeWorkspace(spaces[target], { whileScrolling });
      };

      // "Switch to space N" shortcuts count only the visible spaces.
      ws.shortcutSwitchTo = async function (index) {
        if (store.active === ALL) {
          return original.shortcutSwitchTo.call(this, index);
        }
        const spaces = self.visibleSpaces();
        if (index < 0 || index >= spaces.length) {
          return undefined;
        }
        return this.changeWorkspace(spaces[index]);
      };

      // Lays out the side-by-side space strip (also during swipes). It is
      // synchronous, so getWorkspaces() is filtered only for this one call:
      // visible spaces sit next to each other and a swipe never previews a
      // hidden one.
      ws._organizeWorkspaceStripLocations = function (workspace, ...rest) {
        if (store.active === ALL) {
          return original.organize.call(this, workspace, ...rest);
        }
        const all = this.getWorkspaces();
        const keep = new Set(
          [workspace?.uuid, this.activeWorkspace, this.creatingWorkspaceId].filter(
            Boolean
          )
        );
        const visible = all.filter(s => keep.has(s.uuid) || self.isVisible(s));
        if (visible.length === all.length) {
          return original.organize.call(this, workspace, ...rest);
        }
        const hadOwn = Object.prototype.hasOwnProperty.call(this, "getWorkspaces");
        const previous = this.getWorkspaces;
        this.getWorkspaces = () => [...visible];
        try {
          return original.organize.call(this, workspace, ...rest);
        } finally {
          if (hadOwn) {
            this.getWorkspaces = previous;
          } else {
            delete this.getWorkspaces;
          }
        }
      };

      // A space created while a group mode is on joins that group.
      ws.createAndSaveWorkspace = async function (...args) {
        const mode = store.active;
        const result = await original.createAndSaveWorkspace.apply(this, args);
        if (mode !== ALL && result?.uuid && store.groups.includes(mode)) {
          self.assign(result.uuid, mode);
        }
        return result;
      };

      // Remember the last space used in each mode, to return to it later.
      ws.changeWorkspace = async function (...args) {
        const result = await original.changeWorkspace.apply(this, args);
        try {
          self.#rememberActiveSpace();
        } catch (e) {
          console.error("[Space Groups]", e);
        }
        return result;
      };
    }

    // --- UI ------------------------------------------------------------------

    #addStaticStyle() {
      const style = document.createElementNS("http://www.w3.org/1999/xhtml", "style");
      style.id = `${ID}-static-style`;
      const btn = `#zen-workspaces-button > toolbarbutton[${ID}-group]`;
      const vertical = `:root:not([zen-sidebar-expanded='true'])`;
      style.textContent = `
        /* Zen greys out inactive space icons with a filter on the whole
           button, which would grey the line too. For grouped spaces, move
           that filter onto the icon itself. */
        ${btn} {
          filter: none !important;
          opacity: 1 !important;
        }
        ${btn}:not([active='true'], :hover, [dragged='true']) > .zen-workspace-icon {
          filter: grayscale(1);
          opacity: var(--zen-opacity-70, 0.7);
        }

        /* The group line, along the top edge of the icon. */
        ${btn}::before {
          content: "";
          position: absolute;
          inset-block-start: 1px;
          inset-inline: 3px;
          height: 2px;
          border-radius: 2px;
          background: var(--${ID}-color);
          pointer-events: none;
        }
        /* Inside a run, reach across the gap to join the neighbour's line. */
        ${btn}:not([${ID}-run-start])::before {
          inset-inline-start: 0;
          border-start-start-radius: 0;
          border-end-start-radius: 0;
        }
        ${btn}:not([${ID}-run-end])::before {
          inset-inline-end: -8px;
          border-start-end-radius: 0;
          border-end-end-radius: 0;
        }

        /* Collapsed sidebar: icons stack vertically, so the line runs down
           the left edge instead. */
        ${vertical} ${btn}::before {
          inset-block: 3px;
          inset-inline-start: 1px;
          inset-inline-end: auto;
          width: 2px;
          height: auto;
          border-radius: 2px;
        }
        ${vertical} ${btn}:not([${ID}-run-start])::before {
          inset-block-start: 0;
        }
        ${vertical} ${btn}:not([${ID}-run-end])::before {
          inset-block-end: -8px;
        }
      `;
      document.documentElement.appendChild(style);
    }

    #addShortcut() {
      // Ctrl+Alt+G (Ctrl+Option+G on macOS) cycles: All -> each group -> All.
      // Same pattern as Firefox's browser-graphics-utils.js: a key only works
      // if its keyset is inserted after the key is in it, and the chrome CSP
      // forbids inline oncommand, so the key points at a <command>.
      const commandset = document.createXULElement("commandset");
      commandset.id = `${ID}-commandset`;
      const command = document.createXULElement("command");
      command.id = `${ID}-cmd-cycle`;
      command.addEventListener("command", () => this.cycleMode());
      commandset.appendChild(command);
      document.documentElement.appendChild(commandset);

      const keyset = document.createXULElement("keyset");
      keyset.id = `${ID}-keyset`;
      const key = document.createXULElement("key");
      key.id = `${ID}-key-cycle`;
      key.setAttribute("key", "G");
      key.setAttribute("modifiers", "control,alt");
      key.setAttribute("command", command.id);
      keyset.appendChild(key);
      document.documentElement.appendChild(keyset);
    }

    #targetSpaceUuid(popup) {
      const trigger = popup.triggerNode;
      const fromIcon = trigger?.closest?.("toolbarbutton[zen-workspace-id]");
      if (fromIcon) {
        return fromIcon.getAttribute("zen-workspace-id");
      }
      const fromSpace = trigger?.closest?.("zen-workspace");
      if (fromSpace?.id && this.#ws.getWorkspaceFromId(fromSpace.id)) {
        return fromSpace.id;
      }
      return this.#ws.activeWorkspace;
    }

    #addContextMenu() {
      const popup = document.getElementById("zenWorkspaceMoreActions");
      if (!popup) {
        console.warn("[Space Groups] Space context menu not found.");
        return;
      }
      const anchor = document.getElementById("context_zenSpaceLock");

      const assignMenu = document.createXULElement("menu");
      assignMenu.id = `${ID}-assign-menu`;
      assignMenu.setAttribute("label", "Space group");
      const assignPopup = document.createXULElement("menupopup");
      assignMenu.appendChild(assignPopup);

      const modeMenu = document.createXULElement("menu");
      modeMenu.id = `${ID}-mode-menu`;
      modeMenu.setAttribute("label", "Show space group");
      const modePopup = document.createXULElement("menupopup");
      modeMenu.appendChild(modePopup);

      popup.insertBefore(assignMenu, anchor);
      popup.insertBefore(modeMenu, anchor);

      let targetUuid = null;
      popup.addEventListener("popupshowing", event => {
        if (event.target !== popup) {
          return;
        }
        targetUuid = this.#targetSpaceUuid(popup);
        const hidden = !this.#enabled;
        assignMenu.hidden = hidden;
        modeMenu.hidden = hidden;
      });

      const item = (label, onCommand, attrs = {}) => {
        const el = document.createXULElement("menuitem");
        el.setAttribute("label", label);
        for (const [name, value] of Object.entries(attrs)) {
          if (value !== false && value !== null && value !== undefined) {
            el.setAttribute(name, value === true ? "true" : value);
          }
        }
        el.addEventListener("command", onCommand);
        return el;
      };

      assignPopup.addEventListener("popupshowing", event => {
        if (event.target !== assignPopup) {
          return;
        }
        assignPopup.replaceChildren();
        const uuid = targetUuid;
        const current = this.groupOf(uuid);
        assignPopup.appendChild(
          item("No group (show in every mode)", () => this.assign(uuid, ALL), {
            type: "radio",
            checked: current === ALL,
          })
        );
        for (const group of store.groups) {
          assignPopup.appendChild(
            item(group, () => this.assign(uuid, group), {
              type: "radio",
              checked: current === group,
            })
          );
        }
        assignPopup.appendChild(document.createXULElement("menuseparator"));
        assignPopup.appendChild(
          item("New group…", () => {
            const name = this.createGroup();
            if (name) {
              this.assign(uuid, name);
            }
          })
        );
        if (current !== ALL) {
          const colorMenu = document.createXULElement("menu");
          colorMenu.setAttribute("label", `Color of “${current}”`);
          const colorPopup = document.createXULElement("menupopup");
          const currentColor = colorOf(current).toLowerCase();
          for (const [name, hex] of PALETTE) {
            const colorItem = item(name, () => this.setColor(current, hex), {
              type: "radio",
              checked: hex === currentColor,
            });
            // A swatch in front of the name.
            colorItem.setAttribute(
              "image",
              `data:image/svg+xml,${encodeURIComponent(
                `<svg xmlns='http://www.w3.org/2000/svg' width='16' height='16'><circle cx='8' cy='8' r='6' fill='${hex}'/></svg>`
              )}`
            );
            colorItem.classList.add("menuitem-iconic");
            colorPopup.appendChild(colorItem);
          }
          colorMenu.appendChild(colorPopup);
          assignPopup.appendChild(colorMenu);
        }
      });

      modePopup.addEventListener("popupshowing", event => {
        if (event.target !== modePopup) {
          return;
        }
        modePopup.replaceChildren();
        const active = store.active;
        modePopup.appendChild(
          item("All spaces", () => this.setMode(ALL), {
            type: "radio",
            checked: active === ALL,
            acceltext: "Ctrl+Alt+G cycles",
          })
        );
        for (const group of store.groups) {
          const count = this.#ws
            .getWorkspaces()
            .filter(s => this.groupOf(s.uuid) === group).length;
          modePopup.appendChild(
            item(`Only ${group} (${count})`, () => this.setMode(group), {
              type: "radio",
              checked: active === group,
              disabled: !this.visibleSpaces(group).length,
            })
          );
        }
        modePopup.appendChild(document.createXULElement("menuseparator"));
        modePopup.appendChild(
          item("Sort spaces by group", () =>
            this.sortByGroup().catch(e =>
              console.error("[Space Groups] Sorting failed", e)
            )
          )
        );
        modePopup.appendChild(document.createXULElement("menuseparator"));
        modePopup.appendChild(item("New group…", () => this.createGroup()));
        modePopup.appendChild(
          item("Rename group…", () => this.renameGroup(), {
            disabled: !store.groups.length,
          })
        );
        modePopup.appendChild(
          item("Delete group…", () => this.deleteGroup(), {
            disabled: !store.groups.length,
          })
        );
      });
    }

    #observePrefs() {
      this.#prefObserver = {
        observe: () => this.#onStateChanged(),
        QueryInterface: ChromeUtils.generateQI([
          "nsIObserver",
          "nsISupportsWeakReference",
        ]),
      };
      Services.prefs.addObserver(PREF_ACTIVE, this.#prefObserver);
      Services.prefs.addObserver(PREF_ASSIGNMENTS, this.#prefObserver);
      Services.prefs.addObserver(PREF_GROUPS, this.#prefObserver);
      const colorObserver = {
        observe: () => this.#decorateIcons(),
        QueryInterface: ChromeUtils.generateQI([
          "nsIObserver",
          "nsISupportsWeakReference",
        ]),
      };
      Services.prefs.addObserver(PREF_COLORS, colorObserver);
      window.addEventListener(
        "unload",
        () => {
          Services.prefs.removeObserver(PREF_ACTIVE, this.#prefObserver);
          Services.prefs.removeObserver(PREF_ASSIGNMENTS, this.#prefObserver);
          Services.prefs.removeObserver(PREF_GROUPS, this.#prefObserver);
          Services.prefs.removeObserver(PREF_COLORS, colorObserver);
        },
        { once: true }
      );
      // Spaces added, removed, renamed or reordered (also by Zen's space
      // sync). Zen rebuilds the icons in a capturing listener, so by the time
      // this bubbling one runs the icons are current.
      window.addEventListener("ZenWorkspacesUIUpdate", () => {
        this.#updateStyle();
        this.#decorateIcons();
      });
    }

    init() {
      this.#patch();
      this.#addStaticStyle();
      this.#addShortcut();
      this.#addContextMenu();
      this.#observePrefs();
      this.#onStateChanged();
    }
  }

  // ---------------------------------------------------------------------------
  // Startup
  // ---------------------------------------------------------------------------

  async function start() {
    if (window.gZenSpaceGroups) {
      return;
    }
    if (window.delayedStartupPromise) {
      await window.delayedStartupPromise;
    }
    const ws = window.gZenWorkspaces;
    if (!ws) {
      console.warn("[Space Groups] gZenWorkspaces not found; is this Zen?");
      return;
    }
    await ws.promiseInitialized;
    if (!ws.workspaceEnabled || ws.privateWindowOrDisabled) {
      return;
    }
    const controller = new SpaceGroups(ws);
    window.gZenSpaceGroups = controller;
    controller.init();
  }

  start().catch(e => console.error("[Space Groups] Failed to start", e));
})();
