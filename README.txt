VR Lab 0.0.01 - lab room, furniture, robots, electronics, drone assembly and flight
===================================================================================

OPEN IT
  Quest (no laptop): Quest Browser -> https://arsylanbaimurat.github.io/vr-lab/ -> ENTER VR.
  After the first full load everything is cached and works offline. Use "Install app" in the
  browser menu to add it to the headset's app library.
  Laptop: open the same link in Chrome/Edge (mouse + keyboard), or via Quest Link.

PC CONTROLS
  WASD walk (Shift faster), hold right mouse button + move: look
  Left click: menu row = pick an item up, floor/table = place it, object = select it
  Q / E or mouse wheel: rotate the carried item, Del: delete, Esc: cancel, Tab: hide menu

VR CONTROLS
  Grip on the menu (or its blue bar): grab the whole menu, move it, let go - it stays in the air. "Pin" / "To hand" in the menu.
  Grip on an object: hold it in your hand; let go and it drops onto the table/floor below.
  Left stick: walk, right stick: 30 deg snap turn (with an item in hand: rotate the item)
  Right trigger: press buttons / pick up / place. Menu and spec card sit on the left hand, Y hides them
  B: delete selected (in flight: reset), A: ARM/DISARM in flight, "Exit VR" button in the menu

ROBOT PROGRAMS
  Select an arm robot -> START. It picks the nearest part/module on the table and moves it 70 deg around itself,
  respecting its datasheet reach and payload; otherwise the card shows the error (out of reach / too heavy / no pose).

DRONE ASSEMBLY
  The Assembly guide panel (Drone tab) shows the build order step by step; yellow rings mark the next slots.
  Grab a part with grip, bring it to the ring: green ghost + buzz = right place, let go to fix it.
  "Drone" tab -> "Bench + frame". Take parts from the list and bring them to the frame:
  green dots show free slots, a ghost shows where the part will snap.
  CCW props fit only M1/M2, CW props only M3/M4 (as on the real Source One V6).
  Click a part on the selected frame to take it off. When all 12 required slots are filled, "TAKE OFF" lights up.

FLIGHT
  Mass, thrust, current and capacity come from the parts you installed.
  Modes as in ArduPilot: ALT_HOLD (holds height, throttle stick = climb rate), STABILIZE (manual throttle), ACRO.
  PC: Space ARM, W/S throttle, A/D yaw, arrows pitch/roll, M mode, C camera (pilot / chase / FPV), R reset, Esc back.
  VR (Mode 2): left stick throttle + yaw, right stick pitch + roll.
  USB RC radio (joystick mode) or gamepad: the "Input" button in the menu switches the axis map.
  Hitting a wall/furniture faster than 3 m/s or landing faster than 3.5 m/s = crash.

The layout is saved in the browser automatically. "Save" also downloads vrlab_layout.json,
which can be loaded with the link in the top-right corner.

FILES
  catalog/catalog.json  all 77 items with specs; catalog/*/ .glb models
  room/  room shell from photos; main.js built app (sources in src/)
