# Ship Wheel

An interactive ship's wheel for [Foundry VTT](https://foundryvtt.com/). Grab the wheel and turn it to rotate the selected token: smooth, with inertia and clicking sounds, and everyone at the table sees the token turn.

## Features

- **Turn tokens with a wheel.** Select a token, open the wheel and turn it with the mouse, a pen or a finger. Released with a push, it keeps spinning by inertia.
- **Synced for everyone.** Each player has their own wheel. When a player turns a token with it, everyone sees the token turn live. Two players can't turn the same token at once; different tokens can be turned at the same time.
- **Helmsman's logbook.** The wheel counts how far each player has turned it. The plaque under the wheel shows your own mileage; click it for the leaderboard of all players.
- **Wheel skins.** Choose how the wheel looks and sounds. New skins are added without touching the code.
- **Metric and imperial units.** Mileage is shown in metres and kilometres or in feet and miles, following your game system's settings.
- **Languages:** English, Русский, Українська.
- **API for other modules.** Embed the wheel into your own windows: a ship's course, a compass, an engine telegraph, a wheel of fortune. See [API.md](API.md).

## Installation

In Foundry: **Add-on Modules → Install Module**, paste the manifest URL and press **Install**:

```
https://github.com/trpg-archive/ship-wheel/releases/latest/download/module.json
```

Then enable **Ship Wheel** in your world: **Game Settings → Manage Modules**.

Requires Foundry VTT v13.

## Usage

1. Open the **Token Controls** on the left toolbar and press the wheel button (**Open ship wheel**).
2. Select the token that should turn.
3. Grab the wheel and turn it. The token turns with the wheel.

Move the wheel by dragging its centre handle, resize it by the corner. Press the toolbar button again to close it.

The wheel also turns without a selected token: it only adds to your mileage then.

### Logbook and skins

Click the plaque under the wheel to open the **Helmsmen's logbook**: everyone who has turned the wheel, from the longest distance down. At the bottom of the logbook, **Change wheel** opens the skin picker. Your choice applies only to you.

## Settings

| Setting | Scope | Description |
|---|---|---|
| Wheel diameter (m) | World | Converts wheel turns into distance. Changing it recalculates everyone's mileage, so the leaderboard order stays the same |
| Mileage units | Per player | Auto (follows the game system), metric or imperial |

## Adding your own skins

Skins are listed in `assets/skins/skins.json`. To add one, put the image (and, optionally, a sound) into `assets/skins/` and add an entry:

```json
{
  "id": "pirate",
  "image": "assets/skins/pirate.webp",
  "sound": "assets/skins/pirate.mp3",
  "name": { "en": "Pirate", "ru": "Пиратский", "uk": "Піратський" }
}
```

- `id` is a unique name in Latin letters.
- Paths are relative to the module folder.
- `sound` is optional: without it the skin uses the standard click.
- `name` can also be a single string if no translations are needed.

A square image with the wheel centred works best. Its top is "straight ahead".

## Adding a language

1. Copy `lang/en.json` to `lang/<code>.json` and translate the values. Keep the keys as they are.
2. Add the language to `languages` in `module.json`:

```json
{ "lang": "<code>", "name": "<Language name>", "path": "lang/<code>.json" }
```

## For developers

- [API.md](API.md) explains how to embed the wheel into your module.
- To build the release archive, run from the repository root:

```bash
zip -r ship-wheel.zip module.json scripts assets lang templates styles
```

Attach `ship-wheel.zip` and `module.json` to a GitHub release. The manifest URL always points to the latest release.

## License & credits
Code: MIT License (see LICENSE).
Art: SnowKorshun, all rights reserved (see LICENSE-ASSETS.md).