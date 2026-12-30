# Evolve a Walker

Build a creature from bones and motors, then watch a genetic algorithm teach it
to walk. Everything runs in your browser: no server, no install, no account.

**Play it:** https://aeolus96.github.io/train-a-walker/

Best in landscape. Works with touch or a mouse on phones, tablets and computers.

## How to play

- **Edit** (top right) opens the workbench. Drag out of a joint to grow a bone,
  drag joints to move them, swipe across parts to erase them, and tap a joint to
  switch it between a motor (round rotor) and a locked joint (bolt). Shapes has
  ready-made creatures. Press **Done** to start evolving your design.
- **Speed** cycles 1×, 4×, 8× and Max. **Pause** works while you edit too.
- The bottom bar picks the ground (Flat, Hills, Stairs, Rubble), shows or hides
  the crowd, and switches the camera between **Follow** and **Overview**.
- **Records** replays the record holders. The menu (top left) has the progress
  chart, population size, mutation rate, time per generation and motor power.

Progress is saved in your browser after every generation. On a computer,
evolution keeps going while the tab is in the background.

## How it works

- **Physics:** [planck.js](https://github.com/piqnt/planck.js) (a JavaScript port of
  Box2D) on its own Web Worker thread, at 60 steps a second with two substeps.
- **Bodies:** each bone is a rigid bar; feet are round ends. Joints are either
  motors or welded locks. The ground is solid all the way down, so a thin bone
  can't be pushed through it.
- **Motors:** each motor chases a target angle,
  `offset + amplitude · sin(2π · tempo · t + phase)`, and behaves like a small
  electric motor: full torque when stalled, falling to zero at top speed. Stall
  torque scales with the creature's weight. The menu's motor power sets the
  ceiling, and each creature evolves its own share of it, so some stay walkers
  and others learn to hop.
- **Genes:** one tempo, one power, and an amplitude, phase and offset for every
  motor. The body shape is yours and doesn't evolve.
- **Evolution:** each generation every creature walks for a few seconds. The two
  best pass on unchanged; the rest are bred from the better half by tournament,
  with uniform crossover and Gaussian mutation.
- **Score:** the furthest the creature's centre of mass gets during the round.
  Creatures whose joints are pried apart stop scoring, so glitches never win.
- **Grounds:** seeded and the same every generation. Rubble mixes rough rock,
  steep bumps, broken stairs, trench runs, wide gaps, ledges and slabs hanging
  overhead, and it gets rougher further out.

## Files

- `index.html`: layout and styles
- `js/main.js`: wiring, modes and saving
- `js/worker.js`: the evolution loop on its own thread
- `js/sim.js`: physics, motor model, terrain, scoring and the genetic algorithm
- `js/editor.js`: the touch workbench
- `js/stage.js`: drawing, cameras, the distance ruler and height axis, effects
- `js/audio.js`: an empty stub (the game is silent)
- `lib/planck.min.mjs`: planck.js

## Run it locally

The page uses JavaScript modules and a Web Worker, so it has to be served over
HTTP rather than opened as a file:

```
python3 -m http.server 8000
```

Then open http://localhost:8000.

## License

Apache License 2.0, see [LICENSE](LICENSE). planck.js is MIT licensed, see
[lib/PLANCK-LICENSE.txt](lib/PLANCK-LICENSE.txt).
