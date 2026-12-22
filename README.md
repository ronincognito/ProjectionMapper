# Projection Mapper (browser prototype)

A minimal HeavyM-style projection mapping tool: plain ES modules + WebGL2, no build step, no dependencies.

![The editor with a room mapped in perspective: walls with a drifting gradient, a striped rug on the floor, an edge tracer around the door, rings in the window and glowing outlines on a painting and a mirror. Layers, scenes and the slideshow on the left; output, tempo, audio and the door's properties on the right.](docs/screenshot.png)

## Run

```sh
./run.sh            # serves on http://127.0.0.1:8765 and opens Chrome
```

Use Chrome: it supports placing the output window on a second screen (Window Management API) and Web MIDI later on.

## Workflow

New here? The **[Getting started guide](docs/GETTING-STARTED.md)** walks through the whole setup step by step: projector, reference photo, shapes, effects, scenes, slideshow, tempo and audio.

1. Connect the projector as an **extended** display (not mirrored).
2. Click **Open Output Window**. On Chrome it asks for permission to place the window on the other screen. Double-click the output window, or press **F**, to go fullscreen.
3. Use the **Test Pattern** (key G) to aim and focus the projector. Then turn on **Calibration** (key C), add shapes and drag their corners until they line up with the real surfaces. Corners snap to other shapes' corners and edges (hold ⌘ to place freely). To trace from a photo instead, take a picture of the projected test pattern (ideally from right next to the projector lens) and load it with *Load Reference Photo…* in the settings menu, or drop it on the stage: its corners are found automatically, and the photo is shown warped into projector space behind the shapes (in the editor only). Zoom in for fine work (pinch, ⌘ scroll, or the zoom controls); shift-drag, arrow keys and Tab help with fine alignment.
   - **Multi-select**: shift-click shapes (on the stage, or shift/⌘-click in Layers), drag across an empty part of the stage, or press ⌘A. Drag any selected shape to move them all; arrow keys, ⌘D and ⌫ act on the whole selection.
   - **Circles** are true ellipses inside four corners: scale and rotate them into any oval, or drag a single corner for perspective. *Convert to Ellipse / Polygon* in a shape's menu switches a shape between the two (a hand-drawn round shape gets the ellipse that fits it best).
   - **Rotate and scale**: a box with handles appears around a selection, a selected group, or a single shape (until you select one of its corners). Drag a corner to scale (shift keeps proportions, ⌥ scales from the center), or the round handle above the box to rotate (shift snaps to 15° steps).
4. Organize shapes in the **Layers** tree (groups with their shapes underneath; drag to regroup or reorder, eye icon to hide). Put shapes into **groups** and give each group an effect, two colors, a speed, a brightness, audio reactivity and a line width. A group's **blend mode** (Normal, Add, Screen, Lighten, Multiply, Darken) and **opacity** set how it combines with the groups below it: for example Add for overlapping light, or Multiply as a color filter over a video.
   - **Video**: choose the *Video* effect, then a source: a video file, or a camera / capture device (webcam, HDMI capture card, iPhone Continuity Camera, or a virtual camera such as OBS Virtual Camera to bring in any app or screen). *Fit* chooses crop / letterbox / stretch; *Mapping* plays the video per shape (with perspective) or once across the whole group.
   - **Photo**: choose the *Photo* effect and an image file (JPEG, PNG, …). Same *Fit*, *Mapping* and *Beat Effect* as video; photos are scaled down to at most 2048 px on the longest side (decoded in the background, so scene changes stay smooth). *⚄ Random (Media Folder)* (Photo and Video) picks a random photo or video from the media folder at each scene start and, optionally, every 4–32 bars (never the reference photo).
5. Turn calibration off, set the tempo (type a BPM, or tap **T** starting on the one; press **R** on the one to set the downbeat, which also corrects tempo drift), and optionally enable an audio input (Tempo & Audio panel) so groups can react to the music.
   - **Audio** (per group, in Properties): *Amount* sets how strongly the group follows the music; at 100% it is dark when the chosen part of the music is quiet and at full brightness on every hit. *React To* chooses the part, or **Off** (the default; the amount is kept for when you switch back): **Bass** (kick and bass line, pulses on the beat), **Mid** (vocals, snare, synths) or **Highs** (hi-hats and cymbals, fast flicker). Each band adapts to the song's loudness, and the Tempo & Audio panel shows the three levels as LED meters (click *Levels* to hide them).
   - **Auto Tempo** follows the tempo and beat of the audio input. It only changes the tempo once it has found a clear, steady beat (about 7 seconds into the music, *Locked*), and picks up a new song's tempo a few seconds after it starts. When the beat gets unclear (a fade-out, a break, music without a clear beat) it keeps the current tempo (*Holding* / *No Clear Beat*); hover the status for details. Press **R** once on the one to set the downbeat; auto tempo keeps it. Typing a BPM or tapping turns it off. Very fast music (above about 150 BPM, like drum & bass) may be followed at half tempo.
   - **The Mac's own sound** (Spotify, a browser, any app) instead of a microphone: install the free [BlackHole](https://github.com/ExistentialAudio/BlackHole) (2ch) virtual audio device. In *Audio MIDI Setup*, create a *Multi-Output Device* with your speakers and BlackHole, and select it as the sound output. Then choose BlackHole as the *Audio Input* in the Tempo & Audio panel. You hear the music as usual and the app gets a clean copy, without room noise.
6. Save **scenes** (a snapshot of every group's look and of which shapes are shown) and recall them with keys 1–9. Drag scenes in the list to reorder them (the keys and the slideshow follow the order). Scene changes crossfade; set the time (or Cut) with *Fade* in the Slideshow panel. **▶ Play** runs a slideshow through the scenes, starting with the current one; *Duration* (4 s to 5 min) sets how long each scene stays. The ⏮ / ⏭ buttons, ← / → (with nothing selected) and Page Up / Page Down (also a presenter remote) go to the previous / next scene, all of them, not only 1–9; during a slideshow it keeps playing from there. Clicking in Layers, the scene list or on the stage, or pressing 1–9, stops it. Edits to a scene show a ⤓ icon until you store them; if you switch scenes first, the edits stay with that scene until you store or revert them. *Discard Unsaved Changes* in a scene's menu undoes those edits; with *Auto-update Scenes* on, *Restore Previous Look* undoes the scene's latest editing visit instead.
7. Click the header of Scenes, Slideshow, Tempo & Audio or Output to fold that panel down to its header (remembered per browser). A folded header shows a summary: the current scene, the slideshow countdown, BPM with the beat dots, and the output state.
8. The project autosaves to localStorage. **Export** saves it as *Project Only (.json)*, or as *Project with Media (.zip)*: the project plus every media file it uses (with *Random*, all photos or videos in the media folder), written by the local server straight to Downloads. **Import…** takes either; a zip's media go into `media/` (a file that is there already is not copied again; a different file with the same name gets a numbered name like `clip (2).mp4`, and the project is adjusted).

## Structure

| File | Role |
|---|---|
| `index.html`, `src/editor.js`, `src/editor.css` | Editor UI. It holds the state and is the single source of truth. |
| `output.html`, `src/output.js` | Projector window. It only renders what it receives. |
| `src/renderer.js`, `src/shaders.js` | WebGL2 renderer. One shader handles every shape and effect. |
| `src/geometry.js` | Homography (perspective warp) and hit testing. |
| `src/clock.js` | Shared beat clock, derived from BPM and origin time. |
| `src/audio.js` | Audio input (microphone or e.g. BlackHole): bass/mid/high levels (each with automatic range) and onsets. |
| `src/onset-worklet.js`, `src/beat.js` | Onset detection (audio worklet) and the beat tracker for Auto Tempo. |
| `src/sync.js` | BroadcastChannel messaging between editor and output. |
| `src/project.js` | Project model, defaults and persistence. |
| `src/media.js` | Video and photo sources: the media folder, files in IndexedDB, cameras via getUserMedia; one MediaManager per window. |
| `serve.py` | Local server: no-cache static files, plus saving into `media/` and the zip export / import. |
| `src/testpattern.js` | Projector test pattern (grid, circle, corner markers, resolution). |
| `src/photo.js` | Reference photo: decoding, and finding the test pattern's corners in the photo. |

How it works: each shape is drawn as its bounding box. The fragment shader tests whether each pixel is inside the polygon, computes the perspective UV (homography for quads, bounding box for other polygons) and the distance to the edges, then applies the group's effect. Layer order follows the Layers list: higher in the list = in front. Fill effects are opaque, so a front shape hides what is behind it. Outline and Edge Tracer are transparent inside, so a copy of a shape in an outline group can sit on top of a fill.

## Video notes

- **Media folder:** put videos and photos in the `media/` folder next to `index.html` (kept out of Git). They appear under *Media Folder* in the Source / Image menus and play straight from there, without a file dialog. Only files directly in `media/` are listed, not subfolders.
- Files chosen with *Choose … File…* are copied into `media/` and used from there. A file that is there already (same name and size) is not copied again. A different file with the same name gets a numbered name (`clip (2).mp4`); nothing in the folder is overwritten. The local server does the writing, and only for the app's own page. If it can't (an older `serve.py` still running: restart `run.sh`), the file is stored in the browser (IndexedDB) instead, as older versions did. At the next start the app moves such files (and those of older projects) into `media/` by itself; the reference photo gets a copy there named `reference …`, so it is never a random photo.
- A stored file that is missing (another computer or browser, or after importing a project) is looked up by its name in `media/` (also the reference photo); otherwise choose it again.
- The editor preview and the output window each play their own copy, so a file video can drift slightly between the two. The projector output is what counts.
- Cameras: if Chrome asks for camera permission again in the output window, allow it there (choose "Allow on every visit" to avoid this).

## Ideas for next steps

- Images per group
- Mesh / bezier warping for curved surfaces
- MIDI mapping (Web MIDI) for scenes and parameters
- Crossfade length in beats, per-scene transitions and an automatic sequencer
- Edge masks and soft-edge blending for multiple projectors

## License

[MIT](LICENSE)
