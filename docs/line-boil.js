// Hand-drawn "line boil": redraw the ink wobble a few times a second, like a cel animation on twos.
const noise = document.querySelector("#boil feTurbulence")
if (noise && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
  let seed = 1
  setInterval(() => {
    seed = (seed % 4) + 1
    noise.setAttribute("seed", String(seed))
  }, 140)
}
