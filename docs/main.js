const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)")
// npm's downloads API only accepts ranges up to 18 months, so the total stops counting from launch after that.
const packagePublished = "2026-12-12"

setUpCopyButtons()
setUpNavEdge()
setUpDemoVideo()
setUpTuiLoop()
setUpProjectStats()
document.querySelectorAll(".compare").forEach(setUpCompare)

function setUpCopyButtons() {
  for (const button of document.querySelectorAll("[data-copy]")) {
    const label = button.querySelector(".copy-label")
    const source = document.getElementById(button.dataset.copy)
    let resetTimer = 0
    button.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(source.textContent.trim())
      } catch {
        getSelection().selectAllChildren(source)
        return
      }
      button.dataset.copied = "true"
      label.textContent = "Copied"
      button.setAttribute("aria-label", "Copied the install command")
      clearTimeout(resetTimer)
      resetTimer = setTimeout(() => {
        button.dataset.copied = "false"
        label.textContent = "Copy"
        button.setAttribute("aria-label", "Copy the install command")
      }, 1600)
    })
  }
}

function setUpNavEdge() {
  const nav = document.querySelector(".nav")
  let queued = false
  const update = () => {
    queued = false
    nav.dataset.scrolled = String(scrollY > 4)
  }
  addEventListener("scroll", () => {
    if (!queued) {
      queued = true
      requestAnimationFrame(update)
    }
  }, { passive: true })
  update()
}

function setUpDemoVideo() {
  for (const container of document.querySelectorAll(".video")) {
    container.querySelector(".video-play").addEventListener("click", () => {
      const frame = document.createElement("iframe")
      frame.src = `https://www.youtube-nocookie.com/embed/${container.dataset.videoId}?autoplay=1&rel=0`
      frame.title = "opencode-sentry demo video"
      frame.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen"
      frame.allowFullscreen = true
      container.replaceChildren(frame)
    }, { once: true })
  }
}

// The loop plays only while it is on screen, and never on its own under reduced motion.
function setUpTuiLoop() {
  const video = document.querySelector("video.tui")
  if (!video) return
  if (reducedMotion.matches) {
    video.controls = true
    return
  }
  new IntersectionObserver(([entry]) => {
    if (entry.isIntersecting) video.play().catch(() => { video.controls = true })
    else video.pause()
  }, { threshold: 0.25 }).observe(video)
}

async function setUpProjectStats() {
  const count = new Intl.NumberFormat("en", { notation: "compact" })
  const plural = new Intl.PluralRules("en")
  const show = (name, text) => {
    const badge = document.querySelector(`[data-stat="${name}"]`)
    badge.querySelector(".stat-label").textContent = text
    badge.hidden = false
  }
  const [repo, downloads] = await Promise.allSettled([
    fetchJson("https://api.github.com/repos/DesmondSanctity/opencode-sentry"),
    fetchJson(`https://api.npmjs.org/downloads/point/${packagePublished}:${today()}/opencode-sentry`),
  ])
  if (repo.status === "fulfilled" && Number.isInteger(repo.value.stargazers_count)) {
    const stars = repo.value.stargazers_count
    show("stars", stars === 0 ? "Star on GitHub" : `${count.format(stars)} ${plural.select(stars) === "one" ? "star" : "stars"}`)
  }
  if (downloads.status === "fulfilled" && Number.isInteger(downloads.value.downloads)) {
    const total = downloads.value.downloads
    show("downloads", `${count.format(total)} npm ${plural.select(total) === "one" ? "download" : "downloads"}`)
  }
}

async function fetchJson(url) {
  const response = await fetch(url, { headers: { Accept: "application/json" } })
  if (!response.ok) throw new Error(`${url} answered ${response.status}`)
  return response.json()
}

function today() {
  return new Date().toISOString().slice(0, 10)
}

/*
 * Before/after slider with direct manipulation: the handle tracks the pointer 1:1 from
 * where it was grabbed, keeps the release velocity, projects where a flick is heading,
 * and settles there on a spring. Any animation can be grabbed mid-flight.
 */
function setUpCompare(compare) {
  const handle = compare.querySelector(".compare-handle")
  const keyStep = 0.05
  const grabRadius = 22

  let width = compare.clientWidth
  let position = 0.5 * width
  let velocity = 0
  let target = position
  let spring = null
  let frame = 0
  let lastTime = 0
  let drag = null

  new ResizeObserver(() => {
    const fraction = position / width
    width = compare.clientWidth
    position = target = fraction * width
    render()
  }).observe(compare)

  compare.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return
    stop()
    const left = compare.getBoundingClientRect().left
    const offset = event.clientX - left - position
    const grabbedHandle = Math.abs(offset) <= grabRadius
    drag = {
      id: event.pointerId,
      left,
      offset: grabbedHandle ? offset : 0,
      catchingUp: !grabbedHandle,
      history: [],
    }
    compare.setPointerCapture(event.pointerId)
    handle.dataset.dragging = "true"
    track(event)
  })

  compare.addEventListener("pointermove", (event) => {
    if (drag && event.pointerId === drag.id) track(event)
  })

  compare.addEventListener("pointerup", release)
  compare.addEventListener("pointercancel", release)

  handle.addEventListener("keydown", (event) => {
    const step = event.shiftKey ? keyStep * 4 : keyStep
    const moves = {
      ArrowLeft: position - step * width,
      ArrowDown: position - step * width,
      ArrowRight: position + step * width,
      ArrowUp: position + step * width,
      Home: 0,
      End: width,
    }
    if (!(event.key in moves)) return
    event.preventDefault()
    settle(clamp(moves[event.key], 0, width), 0)
  })

  function track(event) {
    const pointer = event.clientX - drag.left - drag.offset
    drag.history.push({ x: pointer, t: event.timeStamp })
    if (drag.history.length > 6) drag.history.shift()
    target = withRubberBand(pointer)
    if (drag.catchingUp && !reducedMotion.matches) {
      // Pressed away from the handle: let it travel there, then follow 1:1.
      if (Math.abs(target - position) < 1) drag.catchingUp = false
      else return startSpring({ damping: 1, response: 0.25 })
    }
    stop()
    position = target
    render()
  }

  function release(event) {
    if (!drag || event.pointerId !== drag.id) return
    const catchingUp = drag.catchingUp
    const releaseVelocity = velocityFrom(drag.history, event.timeStamp)
    drag = null
    handle.dataset.dragging = "false"
    if (catchingUp) return settle(clamp(target, 0, width), velocity)
    settle(clamp(position + project(releaseVelocity, 0.99), 0, width), releaseVelocity)
  }

  function settle(destination, initialVelocity) {
    target = destination
    if (reducedMotion.matches) {
      stop()
      position = target
      render()
      return
    }
    velocity = initialVelocity
    // Bounce only when a flick carried momentum into the release.
    const flicked = Math.abs(initialVelocity) > 600
    startSpring({ damping: flicked ? 0.8 : 1, response: 0.4 })
  }

  function startSpring(config) {
    spring = config
    if (!frame) {
      lastTime = performance.now()
      frame = requestAnimationFrame(step)
    }
  }

  function step(now) {
    const dt = Math.min((now - lastTime) / 1000, 1 / 30)
    lastTime = now
    // Apple's damping ratio and response mapped to a unit-mass spring.
    const stiffness = (2 * Math.PI / spring.response) ** 2
    const friction = 4 * Math.PI * spring.damping / spring.response
    velocity += (stiffness * (target - position) - friction * velocity) * dt
    position += velocity * dt
    render()
    const resting = Math.abs(target - position) < 0.3 && Math.abs(velocity) < 5
    if (resting && !drag) {
      position = target
      velocity = 0
      render()
      frame = 0
      return
    }
    if (drag && drag.catchingUp && Math.abs(target - position) < 1) {
      drag.catchingUp = false
      frame = 0
      return
    }
    frame = requestAnimationFrame(step)
  }

  function stop() {
    cancelAnimationFrame(frame)
    frame = 0
  }

  function withRubberBand(x) {
    if (x < 0) return -rubberBand(-x, width)
    if (x > width) return width + rubberBand(x - width, width)
    return x
  }

  function render() {
    const percent = clamp(position / width, 0, 1) * 100
    compare.style.setProperty("--position", `${percent}%`)
    compare.style.setProperty("--handle", `${(position / width) * 100}%`)
    const rounded = Math.round(percent)
    handle.setAttribute("aria-valuenow", String(rounded))
    handle.setAttribute("aria-valuetext", `${rounded}% stock tracing`)
  }
}

// A pointer that came to rest before release carries no velocity, however fast it moved earlier.
function velocityFrom(history, releaseTime) {
  if (history.length < 2) return 0
  const last = history[history.length - 1]
  if (releaseTime - last.t > 60) return 0
  const first = history.find((sample) => last.t - sample.t <= 100) ?? history[0]
  const elapsed = (last.t - first.t) / 1000
  return elapsed > 0 ? (last.x - first.x) / elapsed : 0
}

// Apple's momentum projection from Designing Fluid Interfaces; velocity in px/s.
function project(velocity, decelerationRate = 0.998) {
  return (velocity / 1000) * decelerationRate / (1 - decelerationRate)
}

function rubberBand(overshoot, dimension, constant = 0.55) {
  return (overshoot * dimension * constant) / (dimension + constant * overshoot)
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max)
}
