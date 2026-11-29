<img alt="Allusion Extended" src="./screenshot.jpg"/>

# Allusion Extended

Allusion Extended is an independent, community-maintained continuation of [Allusion](https://github.com/allusion-app/Allusion/). It builds on the original project's foundations with a focus on faster browsing, flexible file access, and better visual organization.

## Existing improvements

This fork includes the following additions and quality-of-life improvements:

- **Video support**
  - Video and GIF playback options.
- **Bulk tagging.**
- **Implied tag relationships**
  - Automatic inheritance of implied tags.
  - Fully compatible with advanced search.
- **Extra Properties**
  - Define extra properties for files.
  - Sort files by their extra-property values.
  - Use extra properties in advanced searches.
- **Quality-of-life improvements**
  - Refresh hotkey.
  - Improved tag-tree behavior when dragging, dropping, or expanding items.
  - More versatile tag selection using modifier keys:
    - Hold Alt to select whole tag collections (a tag and its sub-tags); otherwise, only visible tags are selected.
    - Hold Command/Control for additive or subtractive selection.
    - Hold Shift to select multiple items in a range.
  - Improved thumbnail updates when files change.
  - Retry thumbnail generation when it takes too long.
  - Move the tag editor to the side of the main gallery.
  - Find tags using the contextual menu in the tag editor.
  - Adjustable thumbnail padding in the gallery.
  - Multiple optimizations and bug fixes.

See the [releases](https://github.com/arfx/AllusionPlus/releases) and commit history for further changes.

## Development goals

The goal of Allusion Extended is to make the original Allusion concept a faster and more flexible visual reference library for artists. Development focuses on browsing large collections efficiently, accessing files with fewer restrictions, and improving visual organization.

The guiding principle is to preserve Allusion's existing strengths and workflows while extending them incrementally.

### 1. High-performance image loading and gallery

**Reference:** [FlashView](https://flashview.net/de/)

Apply performance techniques inspired by game development to make browsing large image collections feel immediate and responsive.

- Virtualize the gallery so only visible tiles and a small surrounding buffer need active resources.
- Prioritize thumbnails that are visible in the viewport.
- Prefetch thumbnails based on scroll position and direction.
- Reuse image and memory resources to reduce unnecessary allocations.
- Run image decoding and thumbnail generation in background workers.
- Keep background workloads controlled so the interface remains responsive.
- Display cached thumbnails immediately whenever possible.
- Improve diagnostics and recovery for thumbnail-loading failures.

### 2. Direct folder browser

**Reference:** [XnView MP](https://www.xnview.com/en/xnviewmp/)

Make it possible to explore folders directly from the file system, without first importing every image into the Allusion library.

- Browse arbitrary folders and directory trees.
- Enter an absolute folder path in the top filter to jump directly to it.
- Scan nested folders with an explicit, clearly visible recursive mode.
- Save folder paths in Saved Searches and reopen them in both the folder tree and gallery.
- Stream recursive results in batches and use bounded directory/file preparation concurrency.
- Enumerate drive roots without probing every drive for availability; mapped offline drives are checked only when opened.
- Access images in temporary folders, external drives, and existing collections.
- Keep direct file-system browsing distinct from the managed Allusion library.
- Use XnView MP's folder-browsing workflow as a usability reference.

### 3. Ratings and visual organization

**Reference:** [Adobe Lightroom](https://www.adobe.com/products/photoshop-lightroom.html)

Add lightweight visual organization tools that make it easier to curate and revisit references.

- Rate images using a 0–5 star rating system.
- Add color labels for quick visual categorization.
- Filter and search by rating and color label.

### Implementation order

The intended development order is:

1. High-performance image loading and gallery.
2. Direct folder browser.
3. Ratings and visual organization.

These are development goals, not a claim that every item is already implemented. Features will be evaluated and integrated incrementally, with compatibility and stability taking priority.

## Installation

Download available builds from the [GitHub Releases](https://github.com/arfx/AllusionPlus/releases) page.

## Data storage

Application data is stored separately from the application files:

- **Development:** `Data/` in the project directory.
- **Portable Windows build:** `Data/` beside the portable executable.
- **Installed build:** the existing per-user application-data location is retained for compatibility.

When switching an existing development or portable setup to the new layout, the application copies the previous Allusion data directory into `Data/` if the new directory does not already exist. The old directory is left untouched as a fallback. The database keeps its internal name, `Allusion.sqlite`.

## Development

### Requirements

- [Node.js](https://nodejs.org/en/download/)
- [Yarn](https://yarnpkg.com/)

### Quick start

1. Run `yarn install` to install or update dependencies.
2. Run `yarn dev` to build project files into the `/build` directory. This command watches for file changes.
3. In a second terminal, run `yarn start` to launch the application.
4. After modifying source files, refresh the application window with Ctrl/Cmd + R when needed.

### Release build

Run `yarn package` to create a platform-specific package in the `/dist` directory. Packaging is handled by [electron-builder](https://www.electron.build/) and configured in `package.json`.

## Upstream project

Allusion Extended is based on [allusion-app/Allusion](https://github.com/allusion-app/Allusion/). The original project and its contributors remain the foundation of this work. Where practical, useful upstream fixes and improvements should be reviewed and incorporated while keeping fork-specific changes clearly scoped.

For background information about the original application, see the [Allusion website](https://allusion-app.github.io/) and the [original project wiki](https://github.com/allusion-app/Allusion/wiki).

---

Thanks to the original Allusion developers and community for their work. ❤️
