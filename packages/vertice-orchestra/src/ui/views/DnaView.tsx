import * as THREE from 'three'
import { useEffect, useRef } from 'react'
import type { Run } from '../../core/types'

type Props = {
  run: Run
  selected?: string
  onSelect: (agentId: string) => void
}

type AgentVisual = {
  node: THREE.Mesh
  halo: THREE.Mesh
  label: THREE.Sprite
}

type MessageParticle = {
  id: string
  from: string
  to: string
  startedAt: number
  mesh: THREE.Mesh
}

const TAU = Math.PI * 2
const HELIX_RADIUS = 2.15
const HELIX_HEIGHT = 8

function cssColor(name: string, fallback: string): THREE.Color {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return new THREE.Color(value || fallback)
}

function makeLabel(name: string, color: string, font: string): THREE.Sprite {
  const canvas = document.createElement('canvas')
  canvas.width = 512
  canvas.height = 128
  const context = canvas.getContext('2d')
  if (context) {
    context.clearRect(0, 0, canvas.width, canvas.height)
    context.font = `600 36px ${font}`
    context.textAlign = 'center'
    context.textBaseline = 'middle'
    context.fillStyle = color
    context.fillText(name, canvas.width / 2, canvas.height / 2, 480)
  }

  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  const material = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthWrite: false,
  })
  const sprite = new THREE.Sprite(material)
  sprite.scale.set(2.15, 0.54, 1)
  sprite.userData.canvas = canvas
  return sprite
}

function disposeObject(object: THREE.Object3D): void {
  object.traverse((child) => {
    const mesh = child as THREE.Mesh
    mesh.geometry?.dispose()
    const material = mesh.material
    if (Array.isArray(material)) material.forEach((item) => item.dispose())
    else material?.dispose()
    const sprite = child as THREE.Sprite
    const map = sprite.material?.map
    map?.dispose()
  })
}

export default function DnaView({ run, selected, onSelect }: Props) {
  const hostRef = useRef<HTMLDivElement>(null)
  const propsRef = useRef({ run, selected, onSelect })

  useEffect(() => {
    propsRef.current = { run, selected, onSelect }
  }, [run, selected, onSelect])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 100)
    camera.position.set(0, 0, 13)

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.setSize(host.clientWidth, host.clientHeight)
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.setClearColor(0x000000, 0)
    host.appendChild(renderer.domElement)

    const root = new THREE.Group()
    scene.add(root)

    const helix = new THREE.Group()
    root.add(helix)

    const sphereGeometry = new THREE.SphereGeometry(0.105, 16, 12)
    const haloGeometry = new THREE.SphereGeometry(0.19, 16, 12)
    const rungGeometry = new THREE.CylinderGeometry(0.018, 0.018, 1, 6)
    const lineMaterial = new THREE.MeshBasicMaterial({ color: 0x888888, transparent: true, opacity: 0.55 })
    const rungMaterial = new THREE.MeshBasicMaterial({ color: 0x888888, transparent: true, opacity: 0.3 })
    const agents = new Map<string, AgentVisual>()
    const particles: MessageParticle[] = []
    const seenMessages = new Set<string>()
    const raycaster = new THREE.Raycaster()
    const pointer = new THREE.Vector2()
    const clock = new THREE.Clock()

    for (let strand = 0; strand < 2; strand += 1) {
      const points: THREE.Vector3[] = []
      for (let i = 0; i <= 96; i += 1) {
        const t = i / 96
        const angle = t * TAU * 3 + strand * Math.PI
        points.push(new THREE.Vector3(
          Math.cos(angle) * HELIX_RADIUS,
          (t - 0.5) * HELIX_HEIGHT,
          Math.sin(angle) * HELIX_RADIUS,
        ))
      }
      const curve = new THREE.CatmullRomCurve3(points)
      const tube = new THREE.Mesh(
        new THREE.TubeGeometry(curve, 180, 0.018, 5, false),
        lineMaterial.clone(),
      )
      helix.add(tube)
    }

    for (let i = 0; i < 25; i += 1) {
      const t = i / 24
      const angle = t * TAU * 3
      const a = new THREE.Vector3(
        Math.cos(angle) * HELIX_RADIUS,
        (t - 0.5) * HELIX_HEIGHT,
        Math.sin(angle) * HELIX_RADIUS,
      )
      const b = new THREE.Vector3(
        Math.cos(angle + Math.PI) * HELIX_RADIUS,
        (t - 0.5) * HELIX_HEIGHT,
        Math.sin(angle + Math.PI) * HELIX_RADIUS,
      )
      const rung = new THREE.Mesh(rungGeometry, rungMaterial.clone())
      rung.position.copy(a).add(b).multiplyScalar(0.5)
      rung.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize())
      rung.scale.y = a.distanceTo(b)
      helix.add(rung)
    }

    const positionFor = (index: number, count: number): THREE.Vector3 => {
      const t = count <= 1 ? 0.5 : index / (count - 1)
      const angle = t * TAU * 3
      const strand = index % 2
      const theta = angle + strand * Math.PI
      return new THREE.Vector3(
        Math.cos(theta) * HELIX_RADIUS,
        (t - 0.5) * HELIX_HEIGHT,
        Math.sin(theta) * HELIX_RADIUS,
      )
    }

    let lastFrame = 0
    let raf = 0
    let disposed = false
    let dragging = false
    let previousX = 0
    let previousY = 0
    let userRotationX = 0
    let userRotationY = 0
    let zoom = 13
    let themeObserver: MutationObserver | undefined
    let resizeObserver: ResizeObserver | undefined

    const theme = {
      fg: cssColor('--fg', '#111111'),
      muted: cssColor('--muted', '#888888'),
      line: cssColor('--line', '#888888'),
      ok: cssColor('--ok', '#888888'),
      warn: cssColor('--warn', '#888888'),
      err: cssColor('--err', '#888888'),
    }

    const refreshTheme = () => {
      theme.fg = cssColor('--fg', '#111111')
      theme.muted = cssColor('--muted', '#888888')
      theme.line = cssColor('--line', '#888888')
      theme.ok = cssColor('--ok', '#888888')
      theme.warn = cssColor('--warn', '#888888')
      theme.err = cssColor('--err', '#888888')
    }

    const statusColor = (status: string): THREE.Color => {
      if (status === 'error' || status === 'blocked') return theme.err
      if (status === 'working') return theme.ok
      if (status === 'waiting' || status === 'paused') return theme.warn
      return theme.muted
    }

    const syncAgents = (now: number) => {
      const current = propsRef.current
      const list = current.run.agents
      const count = list.length
      const liveIds = new Set(list.map((agent) => agent.id))

      for (const [id, visual] of agents) {
        if (!liveIds.has(id)) {
          helix.remove(visual.node, visual.halo, visual.label)
          disposeObject(visual.node)
          disposeObject(visual.halo)
          disposeObject(visual.label)
          agents.delete(id)
        }
      }

      list.forEach((agent, index) => {
        let visual = agents.get(agent.id)
        if (!visual) {
          const nodeMaterial = new THREE.MeshBasicMaterial({ color: theme.muted })
          const haloMaterial = new THREE.MeshBasicMaterial({
            color: theme.muted,
            transparent: true,
            opacity: 0.13,
            depthWrite: false,
          })
          const node = new THREE.Mesh(sphereGeometry, nodeMaterial)
          const halo = new THREE.Mesh(haloGeometry, haloMaterial)
          const label = makeLabel(agent.name, theme.fg.getStyle(), getComputedStyle(document.documentElement).getPropertyValue('--font').trim() || 'sans-serif')
          node.userData.agentId = agent.id
          helix.add(node, halo, label)
          visual = { node, halo, label }
          agents.set(agent.id, visual)
        }

        const position = positionFor(index, count)
        visual.node.position.copy(position)
        visual.halo.position.copy(position)
        visual.label.position.copy(position).add(new THREE.Vector3(0.25, 0.38, 0))
        const color = statusColor(agent.status)
        ;(visual.node.material as THREE.MeshBasicMaterial).color.copy(color)
        ;(visual.halo.material as THREE.MeshBasicMaterial).color.copy(color)
        const isSelected = current.selected === agent.id
        const pulse = agent.status === 'working' ? 1 + Math.sin(now * 0.005 + index) * 0.18 : 1
        visual.node.scale.setScalar(pulse * (isSelected ? 1.35 : 1))
        visual.halo.scale.setScalar(pulse * (isSelected ? 1.3 : 1))
        ;(visual.halo.material as THREE.MeshBasicMaterial).opacity = agent.status === 'working' ? 0.22 + (pulse - 1) * 0.35 : 0.11
        visual.node.renderOrder = 2
        visual.halo.renderOrder = 1
        visual.label.renderOrder = 3

        const canvas = visual.label.userData.canvas as HTMLCanvasElement | undefined
        const context = canvas?.getContext('2d')
        if (canvas && context) {
          context.clearRect(0, 0, canvas.width, canvas.height)
          context.font = `600 36px ${getComputedStyle(document.documentElement).getPropertyValue('--font').trim() || 'sans-serif'}`
          context.textAlign = 'center'
          context.textBaseline = 'middle'
          context.fillStyle = theme.fg.getStyle()
          context.fillText(agent.name, canvas.width / 2, canvas.height / 2, 480)
          ;(visual.label.material.map as THREE.CanvasTexture).needsUpdate = true
        }
      })
    }

    const endpoint = (id: string): THREE.Vector3 | null => {
      if (id === 'user' || id === 'system') return new THREE.Vector3(0, 0, 0)
      return agents.get(id)?.node.position.clone() ?? null
    }

    const syncMessages = (now: number) => {
      const messages = propsRef.current.run.messages
      for (const message of messages) {
        if (seenMessages.has(message.id)) continue
        seenMessages.add(message.id)
        if (Date.now() - message.at > 8000) continue
        const material = new THREE.MeshBasicMaterial({ color: theme.fg, transparent: true })
        const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.055, 10, 8), material)
        mesh.renderOrder = 4
        helix.add(mesh)
        particles.push({ id: message.id, from: message.from, to: message.to, startedAt: now, mesh })
      }

      for (let i = particles.length - 1; i >= 0; i -= 1) {
        const particle = particles[i]
        const from = endpoint(particle.from)
        const to = endpoint(particle.to)
        const elapsed = now - particle.startedAt
        if (!from || !to || elapsed > 1500) {
          helix.remove(particle.mesh)
          disposeObject(particle.mesh)
          particles.splice(i, 1)
          continue
        }
        const t = Math.min(1, elapsed / 1500)
        const lift = Math.sin(t * Math.PI) * 0.55
        particle.mesh.position.copy(from).lerp(to, t)
        particle.mesh.position.y += lift
        ;(particle.mesh.material as THREE.MeshBasicMaterial).opacity = 1 - t * 0.45
      }
    }

    const onResize = () => {
      const width = host.clientWidth
      const height = host.clientHeight
      if (!width || !height) return
      camera.aspect = width / height
      camera.updateProjectionMatrix()
      renderer.setSize(width, height)
    }

    const onPointerDown = (event: PointerEvent) => {
      dragging = true
      previousX = event.clientX
      previousY = event.clientY
      renderer.domElement.setPointerCapture(event.pointerId)
    }
    const onPointerMove = (event: PointerEvent) => {
      if (!dragging) return
      userRotationY += (event.clientX - previousX) * 0.008
      userRotationX += (event.clientY - previousY) * 0.008
      previousX = event.clientX
      previousY = event.clientY
    }
    const onPointerUp = () => { dragging = false }
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      zoom = THREE.MathUtils.clamp(zoom + event.deltaY * 0.01, 7, 22)
      camera.position.z = zoom
    }
    const onClick = (event: MouseEvent) => {
      if (dragging) return
      const rect = renderer.domElement.getBoundingClientRect()
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1
      raycaster.setFromCamera(pointer, camera)
      const hits = raycaster.intersectObjects([...agents.values()].map((visual) => visual.node), false)
      const id = hits[0]?.object.userData.agentId
      if (typeof id === 'string') propsRef.current.onSelect(id)
    }

    const animate = (time: number) => {
      if (disposed) return
      raf = requestAnimationFrame(animate)
      if (document.hidden || time - lastFrame < 33) return
      lastFrame = time
      refreshTheme()
      syncAgents(time)
      syncMessages(time)
      helix.rotation.y += 0.0018
      helix.rotation.y += userRotationY * 0.002
      helix.rotation.x = userRotationX
      userRotationY *= 0.88
      renderer.render(scene, camera)
    }

    renderer.domElement.addEventListener('pointerdown', onPointerDown)
    renderer.domElement.addEventListener('pointermove', onPointerMove)
    renderer.domElement.addEventListener('pointerup', onPointerUp)
    renderer.domElement.addEventListener('pointercancel', onPointerUp)
    renderer.domElement.addEventListener('wheel', onWheel, { passive: false })
    renderer.domElement.addEventListener('click', onClick)
    resizeObserver = new ResizeObserver(onResize)
    resizeObserver.observe(host)
    themeObserver = new MutationObserver(refreshTheme)
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    onResize()
    raf = requestAnimationFrame(animate)

    return () => {
      disposed = true
      cancelAnimationFrame(raf)
      resizeObserver?.disconnect()
      themeObserver?.disconnect()
      renderer.domElement.removeEventListener('pointerdown', onPointerDown)
      renderer.domElement.removeEventListener('pointermove', onPointerMove)
      renderer.domElement.removeEventListener('pointerup', onPointerUp)
      renderer.domElement.removeEventListener('pointercancel', onPointerUp)
      renderer.domElement.removeEventListener('wheel', onWheel)
      renderer.domElement.removeEventListener('click', onClick)
      disposeObject(root)
      sphereGeometry.dispose()
      haloGeometry.dispose()
      rungGeometry.dispose()
      lineMaterial.dispose()
      rungMaterial.dispose()
      renderer.dispose()
      renderer.domElement.remove()
    }
  }, [])

  return (
    <div
      ref={hostRef}
      className="dna-view"
      style={{
        width: '100%',
        height: '100%',
        minWidth: 0,
        minHeight: 0,
        overflow: 'hidden',
        position: 'relative',
        background: 'var(--bg)',
        fontFamily: 'var(--font)',
        touchAction: 'none',
      }}
    />
  )
}
