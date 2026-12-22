# Getting started

This guide takes you from nothing to a mapped, music-driven projection, in the order that works best. Expect 30–60 minutes for a first setup. Most of that time goes into aiming the projector and drawing shapes.

What you need:
- **A Mac with Google Chrome.** Other browsers can't place the output window on the projector by themselves.
- **A projector**, preferably connected with an **HDMI cable** (or a USB-C/Thunderbolt adapter). AirPlay works, but often at a lower resolution and frame rate (e.g. 1280×720 at 30 Hz) and with noticeable delay.
- **A phone camera** for the reference photo.
- Optional: music from Spotify or another app on the same Mac, for tempo and audio reactions.

---

## 1. Install and start the app

The app runs in Chrome from a small local web server. It installs nothing on your system, and it is only reachable from your own Mac.

1. Get the code (once):
   ```sh
   git clone https://github.com/ronincognito/ProjectionMapper.git
   cd ProjectionMapper
   ```
   Or download it as a ZIP from GitHub and unpack it.
2. Start it:
   ```sh
   ./run.sh
   ```
   This starts the server on `http://127.0.0.1:8765` and opens Chrome. Python 3 comes with macOS; if `run.sh` asks to install the command line tools, accept.
3. Keep the terminal window open while you work. Close it, or press Ctrl+C, to stop the server.

Your project saves automatically in the browser. Use **Export** in the top bar now and then to keep a copy as a file: *Project Only (.json)*, or *Project with Media (.zip)*, which also holds every video and photo the project uses. That one zip is all you need to move your setup to another computer. **Import…** loads either; the media in a zip go into the `media` folder.

### The editor at a glance

![Overview of the editor with its nine areas outlined and numbered: 1 Toolbar and 2 Project in the top bar; 3 Layers, 4 Scenes and 5 Slideshow on the left; 6 Stage in the middle, showing a mapped room; 7 Properties, 8 Tempo & Audio and 9 Output on the right.](guide/overview.png)

| | Area | What it's for |
|---|---|---|
| 1 | **Toolbar** | Add shapes (quad, circle, triangle, polygon), zoom the stage, and the **settings menu** (shape names, snapping, scene auto-update, reference photo). |
| 2 | **Project** | Undo and redo, start a **New** project, **Import…** and **Export** project files (with or without media). |
| 3 | **Layers** | All groups with their shapes, plus the reference photo. Select, rename, reorder (drag), regroup and hide (eye icon). Higher in the list is drawn on top. |
| 4 | **Scenes** | Saved looks of the whole show. Click a scene or press 1–9 to recall it; **+ Scene** saves the current look. |
| 5 | **Slideshow** | Plays the scenes in order: **Play**, previous / next scene (⏮ ⏭), how long each scene stays (*Duration*), and the *Fade* between scenes. |
| 6 | **Stage** | A live preview of what the projector shows, with the scene name above it. Draw and edit shapes here. **Keys** at the bottom lists all shortcuts. |
| 7 | **Properties** | Settings of the selected group: effect, colors, speed, blend mode, brightness, opacity and audio reaction. Grows and scrolls as needed. |
| 8 | **Tempo & Audio** | The beat that drives the effects: BPM, **Tap** (**T**), **Resync** (**R**: set the downbeat) and **Auto Tempo**. Below it, where the sound comes from (microphone or the Mac's own sound via BlackHole), on/off, and level meters for bass, mid and highs. |
| 9 | **Output** | Opens the projector window and shows its status; calibration overlay, test pattern, blackout and the master brightness. |

**Fold panels away.** Click the header of **Scenes**, **Slideshow**, **Tempo & Audio** or **Output** to fold it down to just its header; click again to open it. Layers and Properties then get the space. A folded header still shows the essentials: the current scene, the slideshow countdown (▶ Next in … s), the BPM with the beat dots, and the output state (in orange when the projector window is no longer fullscreen). Shortcut keys keep working while a panel is folded, and the app remembers which panels you folded. When Layers, Scenes or Properties get too long, only their list scrolls; the header stays in place.

![The editor with Scenes, Slideshow, Tempo & Audio and Output folded down to their headers (outlined in orange), leaving the full height to Layers and Properties. The folded headers read: Scenes "Party", Slideshow "▶ Next in 25 s" in green, Tempo & Audio with the four beat dots and "124.0 BPM", and Output "Preview only".](guide/folded-panels.png)

## 2. Connect the projector and extend your screen

1. Connect the projector and switch it on.
2. Open **System Settings → Displays**. The projector appears as a second display.
3. Make sure it is **extended**, not mirrored. If both screens show the same picture, choose the projector and set *Use as* to **Extended display**.
4. Set the projector's resolution to its **native resolution**, the one marked *(default)*. Many projectors, like the HY320Pro, are 1920×1080. Scaled resolutions make edges soft.
5. Optional: click *Arrange…* and drag the projector to the side where it physically stands. That makes moving the mouse between the screens intuitive.

> If macOS switches the projector to a lower resolution over AirPlay, use HDMI if you can. The difference is clearly visible in fine lines.

## 3. Open the output window on the projector

1. In the app's **Output** panel (bottom right), click **Open Output Window**.
2. The first time, Chrome asks for permission to manage windows on all your screens. Click **Allow**. The output window then opens directly on the projector.
   - Without permission, or in another browser, it opens as a small window on your main screen. Drag it onto the projector yourself.
3. Click inside the output window and press **F**, or double-click it, to make it fullscreen.
4. Check the status under the button: **Output connected · 1920×1080 · fullscreen** (in green) means all is well. If it turns orange (*Output not fullscreen*), click the projector image and press **F** again.

   ![The Output panel with the status "Output connected · 1920×1080 · fullscreen" in green, above the Calibration Overlay, Test Pattern and Blackout switches and the Master slider.](guide/output.png)

Good to know:
- The output window only shows what the editor sends it. Do all the work in the editor; the output follows live.
- Clicking **Open Output Window** again while it's open brings it to the front without reloading it.
- Opening a file dialog (for example to choose a video) can make macOS drop the output out of fullscreen. Click the projector image and press **F** to fix it.
- Settings that rarely change (shape names, snapping, scene auto-update, the reference photo) are in the **settings menu** (the sliders icon in the top bar).

## 4. Show the test pattern and position the projector

1. Turn on **Test Pattern** in the Output panel, or press **G**. The projector shows a grid with corner markers, a center cross, a circle and the output resolution.

   ![The stage with the test pattern on: a grid over the whole output, corner markers, a circle and the resolution 1920 × 1080 in the center.](guide/test-pattern.png)

2. Place the projector so the image covers everything you want to project onto, with a little margin.
   - The circle should look round on a wall facing the projector; an oval means the aspect ratio or keystone is off. Turn off the projector's own keystone correction if you can: it costs sharpness, and the shapes correct perspective anyway.
   - Keep it as straight-on as practical. Moderate angles are no problem, because shapes are drawn in perspective.
   - Fix the projector in place (tape, a stand). **Every move after this point means redoing the alignment.**
3. Focus the projector on the grid lines, ideally on the surfaces that matter most.
4. Leave the test pattern on for the next step.

## 5. Take a reference photo

The reference photo lets you draw shapes on screen instead of on the wall. It works best when the camera sees the scene exactly the way the projector does.

1. With the test pattern still projected, take a photo **from as close to the projector's lens as possible**: hold the phone right next to it or just above it, aiming the same way.
   - Even a small offset makes objects in front of the wall (furniture, frames, door posts) shift relative to the projected image. Close to the lens, that offset almost disappears.
   - Make sure all four corners of the projected test pattern are in the photo.
   - Use the normal 1× lens. Wide-angle lenses distort straight lines.
   - Dim the room a bit so the grid is clearly visible, but keep enough light to recognise the surfaces.
2. Send the photo to the Mac (AirDrop, Photos) as **JPEG or PNG**. HEIC photos from an iPhone can't be read by Chrome. Share or export them as JPEG, or set the iPhone camera to *Most Compatible*.

## 6. Add the photo and align its corners

1. Load the photo with **Load Reference Photo…** in the settings menu, or simply **drop the file on the stage**.
2. The app looks for the four corners of the projected test pattern in the photo and shows them.
   - **Found:** check that each corner marker sits exactly on a corner of the projected test pattern.
   - **Not found:** drag the four markers onto the corners yourself.
   - Zoom in for precision: pinch, ⌘-scroll, or the zoom buttons. Pan by scrolling or holding Space while dragging.

   ![Aligning a reference photo of a room with the projected test pattern on its walls. The four corner markers (Top left, Top right, Bottom right, Bottom left) sit on the corners of the projected grid; a bar above asks to check them, with Cancel and Done buttons.](guide/align.png)

3. Click **Done**. The photo is now warped into the projector's view and sits behind the shapes as the **Reference Photo** at the bottom of the Layers panel.
4. Select the photo row to set its **opacity** and to show it in **grayscale**. Grayscale makes coloured shapes easier to see.

The photo is only visible in the editor, never on the projector. To redo the corners later, right-click the photo row and choose **Re-align Corners**. **Replace Photo…** loads a new one after you move the projector.

You can now turn off the test pattern (**G**).

## 7. Create shapes for the surfaces

Every surface you want to light (a wall, a door, a window, a painting, a box) gets its own shape.

1. Choose a shape in the toolbar above the stage:
   - **Quad** (**Q**): a four-cornered shape. The most useful one: walls, doors, frames and boxes are quads in perspective.
   - **Circle** (**Ellipse**): a true, smooth ellipse inside four corners. Scale it into any oval and rotate it with the box handles; dragging a single corner tilts it in perspective, like a round mirror or clock on a wall seen from the side.
   - **Triangle**.
   - **Polygon** (**P**): click corner by corner, press **↩** to finish. For irregular surfaces.
2. Drag the shape's **corners** onto the corners of the surface in the photo. Drag **inside** the shape to move it as a whole.
3. Useful while drawing:
   - Corners **snap** to other shapes' corners and edges, so neighbouring surfaces share an edge without gaps. Hold **⌘** to place freely, or press **S** to turn snapping off.
   - **Double-click an edge** to add a corner, **⌥-click** a corner to remove it (not on an ellipse: it always has its four corners).
   - **Convert to Ellipse** in a shape's **…** menu turns a polygon into the ellipse that fits it best (a quad: the ellipse inside its corners). Handy for round things traced by hand. **Convert to Polygon** goes the other way, if you want to bend an ellipse into another shape.
   - **⇧-drag** for fine adjustment, **arrow keys** to nudge by 1 px (⇧ for 10 px), **Tab** to step through a shape's corners. **Esc** goes from a selected corner back to the whole shape (with its scale and rotate handles); press it again to deselect.
   - Select several shapes with **⇧-click** or by dragging across an empty area. Then move, rotate (round handle) or scale (box corners) them together.
   - **⌘D** duplicates, **⌫** deletes, **⌘Z** undoes.
4. Give shapes recognisable names (double-click the name in Layers, or select it and press **↩**). Press **N** to show the names on the stage.

![The editor with the reference photo in grayscale behind the shapes: walls, floor, ceiling, door, window, mirror, painting and rug, each traced as a shape. The door is selected, with its corner handles and rotate handle; Layers on the left lists the groups and their shapes.](guide/shapes-on-photo.png)

## 8. Fine-tune on the real projection

The photo is never perfect, so finish the shapes while looking at the wall.

1. Turn on **Calibration Overlay** (**C**). The projector now shows every shape's outline, with the selected shape highlighted.
2. Select a shape and adjust its corners while watching the projection, not the screen. Use **⇧-drag** and the **arrow keys** for the last pixels.
3. Lower the reference photo's opacity, or hide it with the eye icon, if it distracts.
4. Turn the calibration overlay off (**C**) when everything lines up.

## 9. Add effects and organise groups

Effects belong to **groups**, not to single shapes: every shape in a group shows the group's effect. That makes it easy to change many surfaces at once.

1. In the **Layers** panel, click **+ Group** to make a group. It appears above the selected group, or at the top. To rename a group or shape, double-click its name (or select it and press Enter), type the new name and press Enter; Esc cancels.
2. Drag shapes into groups: for example *Walls*, *Door and Windows*, *Art*.
3. Select a group (or one of its shapes) to edit it in the **Properties** panel (top right):
   - **Effect → Style:** Solid, Gradient, Pulse, Strobe, Scan Line, Outline, Outline Glow, Edge Tracer, Rainbow, Stripes, Rings, Alternate A/B, Chase, Video or Photo. The line under the menu explains each one.
   - **Colors A and B**, **Speed** (in beats, so effects follow the tempo), **Line Width** and **Tail** where the effect uses them. For Edge Tracer, **Direction** sets which way the light runs around each shape on the wall: clockwise or counterclockwise, however the shape was drawn. For Stripes, Gradient and Rainbow, **Direction** is where the pattern moves to, as seen on the wall (0° up, 90° right): drag the little dial (it snaps to 15°, Shift for 1°), type a value, or pick a compass direction from **▾**. For Rings, **Direction** is **Outward** (each ring grows out of the center) or **Inward** (it starts at the edge on the beat and closes in).
   - **Mix:** **Brightness** sets how bright the group is. **Blend** sets how it combines with the groups below it (Add for overlapping light, Multiply as a colour filter), and **Opacity** how much of them shows through.
   - **Audio:** see section 12.
   - **Copy Properties** / **Paste Properties** (in a group's **⋯** menu or right-click, or **⌥⌘C** / **⌥⌘V**) copy everything in this panel from one group to another, including its video or photo, but not its name, shapes or visibility. Paste goes to the selected group, or to the groups of all selected shapes (with **⌘A**, to every visible group). It also works across scenes, and **⌘Z** undoes it.

   ![The Properties panel for the Door group: Effect section with Style Edge Tracer, colors A and B, Speed, Line Width and Tail, and Direction Clockwise; Mix section with Brightness, then Blend and Opacity on one row; Audio section with React To Bass and Amount 75% on one row.](guide/properties.png)

4. The order in Layers matters: groups higher in the list are drawn on top of the ones below.
5. The **eye icon** hides a group or shape. Right-click any row for more options.

Number fields work like a slider: **drag the label** to change the value (⇧ for fine steps), **click the value** to type one, or use the **▾** for common values.

**Video:** choose the *Video* style, then a video file or a camera. Cameras include capture cards, iPhone Continuity Camera and virtual cameras such as OBS, which can bring in any app or screen. *Mapping* chooses between one video per shape (following its perspective) and one video spread across the whole group.

**Photo:** choose the *Photo* style, then an image (JPEG, PNG and other image formats). It has the same *Fit*, *Mapping* and *Beat Effect* settings as video. Large photos are scaled down to 2048 pixels on the longest side, still more than a projector shows, so scene changes stay smooth.

**Random photo or video:** choose *⚄ Random (Media Folder)* as the image (Photo) or source (Video), and the group shows a random photo or video from the media folder. It picks a new one each time the scene starts, and with *New Photo* / *New Video* also every 4, 8, 16 or 32 bars, crossfading on the bar line. A random video starts from its beginning; the next one is loaded ahead (paused), so the change is smooth. The reference photo is never picked, nor any file whose name starts with "reference". The editor and the projector always show the same one.

**The media folder.** Keep your videos and photos in the `media` folder inside the app's folder. They are listed under *Media Folder* in the Source and Image menus, so you pick them without a file dialog (which can make the projector drop out of fullscreen). Files you choose with *Choose … File…* from elsewhere are copied into the `media` folder, so all your media end up in one place. If the folder already has a file with that name, the app uses it when it's the same file (same size), and otherwise saves yours as e.g. `clip (2).mp4`; it never overwrites anything. Only files directly in `media` are listed, not those in subfolders.

Older projects may still have files stored in the browser: the app moves them into the folder by itself when it starts. When a project is imported elsewhere and such a file is missing, the app looks for a file with the same name in the `media` folder (also for the reference photo).

## 10. Create scenes

A **scene** stores the look of every group (effect, colours, speed, blend…) and which shapes are visible. Switching scenes changes the whole show at once.

1. Set up a look and click **+ Scene** in the Scenes panel. Rename it by double-clicking its name (or with **Rename** in its menu, **···** or right-click): type the new name and press Enter; Esc cancels.
2. Change the look, and click **+ Scene** again for the next one. Make as many as you like.
3. Recall a scene by clicking it, or with keys **1–9** (in list order). Drag scenes to reorder them.
4. **Editing a scene:** recall it and change things. The scene name above the stage and the scene row show a **⤓** icon: click it to store the changes in the scene.
   - If you switch scenes before storing, the changes stay with that scene as a draft until you store them or choose **Discard Unsaved Changes** in the scene's menu (**···** or right-click).
   - Prefer every change to be saved straight into the active scene? Turn on **Auto-update Scenes** in the settings menu. **Restore Previous Look** in the scene's menu then undoes your latest editing visit.

## 11. Slideshow

The **Slideshow** panel (bottom left) plays the scenes one after another.

![The Scenes panel with three scenes (Evening, Party, Calm) and the Slideshow panel below it with previous, Play and next buttons, Duration 30 s and Fade 2 s.](guide/scenes-slideshow.png)

1. **Duration:** how long each scene stays, from 4 seconds to 5 minutes. Drag the label, type a value (like `30`, `1:30` or `2m`) or pick one from **▾**.
2. **Fade:** how scene changes blend (crossfade), from **Cut** to several seconds. This applies to every scene change, also when you click a scene or press 1–9.
3. Click **▶ Play**. The slideshow starts with the current scene and loops through the list. The playing scene shows its progress in the list, and **▶ Slideshow running** appears in orange above the middle of the stage, so you can see at a glance that a show is on.
4. It stops when you click **■ Stop**, select something in Layers or the scene list, click on the stage, or press 1–9. That way you can take over by hand at any moment.
5. **⏮ / ⏭** go to the previous / next scene, through the whole list (keys 1–9 only reach the first nine). The keys are **←** / **→** (with nothing selected) and **Page Up** / **Page Down**, which is what a presenter remote sends. During a slideshow these don't stop it: the show keeps playing from the new scene.

## 12. Tempo and audio

Most effects move **in beats**: a Pulse flashes on every beat, a Chase steps per beat, a Strobe follows the tempo. The **Tempo & Audio** panel sets those beats, and can take them from the music.

### Setting the tempo by hand
- Type the **BPM**, or **tap** it: press **T** in time with the music, starting on the first beat of a bar ("the one").
- Press **R** (or the **R** button) exactly on "the one" to set the **downbeat**. This also corrects drift if the tempo was slightly off.
- The four dots next to the BPM count the beats of the bar: each one blinks on its beat, and the larger white one swells on the downbeat (the one), so you can check it against the music.

### Getting sound into the app
In the lower half of the **Tempo & Audio** panel, choose where the sound comes from (*Audio Input*) and turn it on with the **switch** in front of it:
- **Microphone:** listens to the room. Simple, but also picks up voices and noise.
- **The Mac's own sound** (Spotify, a browser, any app): cleaner and more reliable. Set it up once:
  1. Install the free [BlackHole 2ch](https://github.com/ExistentialAudio/BlackHole) virtual audio device (`brew install blackhole-2ch`, or the installer on its site). If it doesn't show up afterwards, restart the audio system with `sudo killall coreaudiod` or restart the Mac.
  2. Open **Audio MIDI Setup**, click **+**, choose **Create Multi-Output Device**, and tick your speakers or headphones plus **BlackHole 2ch**. Keep your speakers as the primary (top) device, and tick *Drift Correction* for BlackHole.
  3. In **System Settings → Sound → Output**, choose the Multi-Output Device. You hear the music as usual and BlackHole carries a copy.
  4. In the app, choose **BlackHole 2ch** as the *Audio Input* and turn on the switch in front of it.

  A Multi-Output Device has no macOS volume control, so set the volume in Spotify or on your speakers. Switch the sound output back when you're done.

Click **Levels** to show or hide the meters for **Bass**, **Mid** and **Highs**.

### Auto Tempo
Turn on **Auto Tempo** (below the BPM) to have the tempo follow the music:
- It listens for a few seconds and only changes the tempo once it has found a **clear, steady beat** (status **Locked**, in green).

  ![The Tempo & Audio panel at 124 BPM with the T and R buttons, Auto Tempo on and the status Locked; the hover info reads "Following the beat of the audio input. Press R on the one to set the downbeat; this also fine-tunes the timing, which is kept for the next songs. Detected 124.0 BPM · clarity 7.8 / 12.1 (needs 4 / 7)". Below it the audio input switched on, and the Bass, Mid and Highs LED meters.](guide/tempo-audio.png)

- While the beat is unclear (an intro, a break, a fade-out) it keeps the current tempo (**Holding**, or **No Clear Beat** if it never locked). Hover over the status for details.
- A new song's tempo is picked up a few seconds after it starts.
- It finds the beat, but not which beat is "the one". Press **R** once on the one; Auto Tempo keeps it from then on.
- If the beat looks slightly early or late, press **R** on the one a few times: Auto Tempo keeps the average difference as a timing offset (shown as e.g. *Locked · −60 ms*). It's kept for the next songs, since part of it is usually the projector's delay (AirPlay shows the image a little late), so R only needs a small touch-up per song. Turning Auto Tempo off clears it.
- Typing a BPM or tapping turns Auto Tempo off, so you can always take over by hand.
- Very fast music (above about 150 BPM, such as drum & bass) may be followed at half tempo.

### Audio reactions per group
In a group's Properties, the **Audio** section makes the group follow the music directly, on top of the tempo:
- **React To:** **Off** (the default: the group ignores the music), **Bass** (kick and bass line: pulses on the beat), **Mid** (vocals, snare, synths) or **Highs** (hi-hats and cymbals: fast flicker).
- **Amount** (next to it, greyed out while Off): how strongly it follows. At 100% the group is dark when that part of the music is quiet and at full brightness on every hit. At 50% it moves between half and full brightness.

Each band adapts to the loudness of the song by itself, so this works for quiet and loud music alike. Give different groups different bands, for example the walls pulsing with the bass and the window frames flickering with the hi-hats.

---

## Quick reference

| Key | Action |
|---|---|
| **G** / **C** / **B** | Test pattern / calibration overlay / blackout |
| **Q** / **P** | Add quad / draw polygon (↩ to finish) |
| **⇧-drag**, **arrows** | Fine adjustment, nudge 1 px (⇧ 10 px) |
| **⌘-drag** | Move without snapping |
| **⌘D** / **⌫** / **⌘Z** | Duplicate / delete / undo |
| **⌥⌘C** / **⌥⌘V** | Copy / paste a group's properties |
| **⌥-click** a group's ▸ | Expand / collapse all groups |
| **1–9** | Recall scene |
| **←** / **→**, **Page Up** / **Page Down** | Previous / next scene |
| **T** / **R** | Tap tempo / downbeat now |
| **F** (in the output window) | Fullscreen |

The **Keys** button at the bottom left of the stage lists all shortcuts.
