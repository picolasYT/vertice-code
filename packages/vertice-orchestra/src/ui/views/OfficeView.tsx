import { useEffect, useRef } from 'react';
import { Application, Container, Graphics, Text } from 'pixi.js';
import type { Run, Agent, Task, TeamMessage } from '../../core/types';

type Props = {
  run: Run;
  selected?: string;
  onSelect: (agentId: string) => void;
};

type Palette = {
  bg: number;
  fg: number;
  muted: number;
  line: number;
  panel: number;
  ok: number;
  warn: number;
  err: number;
};

type Point = { x: number; y: number };

type Meeting = {
  until: number;
  message: TeamMessage;
};

type Actor = {
  root: Container;
  art: Graphics;
  name: Text;
  bubble: Container;
  bubbleArt: Graphics;
  bubbleText: Text;
  slot: number;
  x: number;
  y: number;
  phase: number;
  facing: number;
  moving: boolean;
  hovered: boolean;
};

const WIDTH = 760;
const DESK_TOP = 246;
const ROW_HEIGHT = 106;
const COLUMNS = 5;
const SPEED = 150;

function hash(value: string): number {
  let result = 2166136261;
  for (let i = 0; i < value.length; i++) {
    result = Math.imul(result ^ value.charCodeAt(i), 16777619);
  }
  return result >>> 0;
}

function deskPosition(slot: number): Point {
  return {
    x: 54 + (slot % COLUMNS) * 144,
    y: DESK_TOP + Math.floor(slot / COLUMNS) * ROW_HEIGHT,
  };
}

function rect(
  g: Graphics,
  x: number,
  y: number,
  width: number,
  height: number,
  color: number,
): void {
  g.rect(x, y, width, height).fill(color);
}

function indicator(agent: Agent): string {
  switch (agent.status) {
    case 'waiting':
      return '?';
    case 'blocked':
    case 'error':
      return '!';
    case 'paused':
      return 'II';
    case 'cancelled':
      return '×';
    case 'done':
      return '✓';
    case 'idle':
      return '';
    default:
      return agent.activity === 'thinking' ? '…' : '';
  }
}

function statusColor(agent: Agent, p: Palette): number {
  if (agent.status === 'blocked' || agent.status === 'error') return p.err;
  if (agent.status === 'waiting' || agent.status === 'paused') return p.warn;
  if (agent.status === 'done') return p.ok;
  return p.muted;
}

export default function OfficeView({ run, selected, onSelect }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const latest = useRef({ run, selected, onSelect });
  latest.current = { run, selected, onSelect };

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const app = new Application();
    const world = new Container();
    const scenery = new Graphics();
    const labels = new Container();
    const people = new Container();
    const actors = new Map<string, Actor>();
    const slots = new Map<string, number>();
    const meetings = new Map<string, Meeting>();
    const seenMessages = new Set<string>();

    let disposed = false;
    let initialized = false;
    let raf = 0;
    let lastFrame = 0;
    let lastSimulation = 0;
    let width = 1;
    let height = 1;
    let worldHeight = 460;
    let nextSlot = 0;
    let layoutDirty = true;
    let paletteKey = '';
    let fontFamily = 'sans-serif';
    let currentRunId: string | undefined;

    let palette: Palette = {
      bg: 0xffffff,
      fg: 0x000000,
      muted: 0x777777,
      line: 0xaaaaaa,
      panel: 0xeeeeee,
      ok: 0x777777,
      warn: 0x777777,
      err: 0x777777,
    };

    // El canvas auxiliar resuelve también colores CSS modernos y variables heredadas.
    const colorCanvas = document.createElement('canvas');
    colorCanvas.width = colorCanvas.height = 1;
    const colorContext = colorCanvas.getContext('2d', {
      willReadFrequently: true,
    });

    function parseColor(value: string, fallback: number): number {
      if (!colorContext || !value.trim()) return fallback;
      colorContext.clearRect(0, 0, 1, 1);
      colorContext.fillStyle = `#${fallback.toString(16).padStart(6, '0')}`;
      colorContext.fillStyle = value.trim();
      colorContext.fillRect(0, 0, 1, 1);
      const rgba = colorContext.getImageData(0, 0, 1, 1).data;
      return (rgba[0] << 16) | (rgba[1] << 8) | rgba[2];
    }

    function updatePalette(): void {
      const css = getComputedStyle(host!);
      const keys: (keyof Palette)[] = [
        'bg', 'fg', 'muted', 'line', 'panel', 'ok', 'warn', 'err',
      ];
      const values = keys.map((key) => css.getPropertyValue(`--${key}`));
      const font = css.fontFamily;
      const key = `${values.join('|')}|${font}`;

      if (key === paletteKey) return;
      paletteKey = key;
      fontFamily = font || 'sans-serif';
      keys.forEach((name, index) => {
        palette[name] = parseColor(values[index], palette[name]);
      });
      layoutDirty = true;

      for (const actor of actors.values()) {
        actor.name.style.fontFamily = fontFamily;
        actor.bubbleText.style.fontFamily = fontFamily;
      }
    }

    function makeText(
      text: string,
      size: number,
      color: number,
    ): Text {
      const label = new Text({
        text,
        style: {
          fontFamily,
          fontSize: size,
          fill: color,
          fontWeight: '500',
        },
        resolution: Math.min(window.devicePixelRatio || 1, 2),
      });
      label.roundPixels = true;
      return label;
    }

    function plant(x: number, y: number): void {
      rect(scenery, x + 7, y + 16, 14, 14, palette.line);
      rect(scenery, x + 5, y + 15, 18, 4, palette.fg);
      rect(scenery, x + 13, y, 3, 17, palette.muted);
      rect(scenery, x + 3, y + 5, 11, 6, palette.fg);
      rect(scenery, x + 16, y + 1, 9, 6, palette.muted);
      rect(scenery, x + 8, y - 3, 7, 7, palette.fg);
    }

    function zoneLabel(text: string, x: number, y: number): void {
      const label = makeText(text, 11, palette.muted);
      label.position.set(x, y);
      labels.addChild(label);
    }

    function drawScenery(): void {
      scenery.clear();
      for (const child of labels.removeChildren()) child.destroy();
      const p = palette;

      rect(scenery, 0, 0, WIDTH, worldHeight, p.bg);
      rect(scenery, 12, 72, WIDTH - 24, worldHeight - 84, p.panel);

      // Tablones escalonados, sin texturas externas.
      for (let y = 74, row = 0; y < worldHeight - 12; y += 18, row++) {
        rect(scenery, 12, y, WIDTH - 24, 1, p.line);
        for (let x = 12 + (row % 2) * 48; x < WIDTH - 12; x += 96) {
          rect(scenery, x, y, 1, Math.min(18, worldHeight - 12 - y), p.line);
          rect(scenery, x + 13, y + 7, 16, 1, p.muted);
        }
      }

      rect(scenery, 0, 0, WIDTH, 70, p.panel);
      rect(scenery, 0, 67, WIDTH, 5, p.fg);
      rect(scenery, 0, 72, 12, worldHeight - 72, p.line);
      rect(scenery, WIDTH - 12, 72, 12, worldHeight - 72, p.line);
      rect(scenery, 0, worldHeight - 12, WIDTH, 12, p.line);

      for (const x of [52, 275, 532]) {
        rect(scenery, x, 13, 140, 44, p.fg);
        rect(scenery, x + 4, 17, 132, 36, p.bg);
        rect(scenery, x + 68, 17, 4, 36, p.line);
        rect(scenery, x + 4, 33, 132, 3, p.line);
        rect(scenery, x - 3, 57, 146, 4, p.muted);
      }

      zoneLabel('BIBLIOTECA', 28, 82);
      rect(scenery, 28, 102, 176, 46, p.fg);
      rect(scenery, 32, 106, 168, 38, p.panel);
      for (let i = 0; i < 22; i++) {
        const bookHeight = 19 + (i % 4) * 4;
        rect(
          scenery,
          36 + i * 7,
          140 - bookHeight,
          5,
          bookHeight,
          i % 2 ? p.muted : p.line,
        );
      }
      rect(scenery, 28, 141, 176, 5, p.fg);

      zoneLabel('REUNIONES', 286, 82);
      rect(scenery, 265, 100, 248, 105, p.line);
      rect(scenery, 268, 103, 242, 99, p.bg);
      for (const x of [304, 355, 406, 457]) {
        rect(scenery, x, 114, 19, 13, p.muted);
        rect(scenery, x, 181, 19, 13, p.muted);
      }
      rect(scenery, 291, 133, 196, 47, p.fg);
      rect(scenery, 295, 137, 188, 36, p.panel);
      rect(scenery, 302, 143, 23, 15, p.bg);
      rect(scenery, 451, 147, 8, 8, p.muted);
      rect(scenery, 452, 145, 6, 2, p.fg);

      zoneLabel('DESCANSO', 548, 82);
      rect(scenery, 549, 105, 130, 36, p.muted);
      rect(scenery, 549, 105, 9, 45, p.fg);
      rect(scenery, 670, 105, 9, 45, p.fg);
      rect(scenery, 558, 127, 112, 20, p.line);
      rect(scenery, 612, 108, 2, 33, p.fg);
      rect(scenery, 583, 168, 71, 18, p.fg);
      rect(scenery, 587, 170, 63, 11, p.panel);
      plant(704, 109);
      plant(226, 111);
      zoneLabel('ESCRITORIOS', 28, 220);

      for (const slot of slots.values()) {
        const d = deskPosition(slot);
        rect(scenery, d.x - 22, d.y + 42, 28, 18, p.muted);
        rect(scenery, d.x - 23, d.y + 42, 30, 4, p.fg);
        rect(scenery, d.x - 33, d.y + 10, 112, 32, p.fg);
        rect(scenery, d.x - 30, d.y + 13, 106, 24, p.line);
        rect(scenery, d.x - 29, d.y + 41, 5, 12, p.fg);
        rect(scenery, d.x + 68, d.y + 41, 5, 12, p.fg);
        rect(scenery, d.x + 4, d.y - 6, 43, 28, p.fg);
        rect(scenery, d.x + 7, d.y - 3, 37, 21, p.bg);
        rect(scenery, d.x + 23, d.y + 22, 5, 6, p.fg);
        rect(scenery, d.x + 15, d.y + 27, 22, 3, p.muted);
        rect(scenery, d.x + 3, d.y + 32, 43, 5, p.panel);
        rect(scenery, d.x + 58, d.y + 21, 7, 11, p.bg);
      }
    }

    function fit(): void {
      if (!initialized) return;
      const available = Math.min(width / WIDTH, height / worldHeight);
      const scale = available >= 1 ? Math.floor(available) : available;
      world.scale.set(Math.max(0.001, scale));
      world.position.set(
        Math.floor((width - WIDTH * scale) / 2),
        Math.floor((height - worldHeight * scale) / 2),
      );
    }

    function createActor(agent: Agent, slot: number): Actor {
      const root = new Container();
      const art = new Graphics();
      const name = makeText(agent.id === 'director' ? 'Byte' : agent.name, 10, palette.fg);
      name.anchor.set(0.5, 0);
      name.position.set(0, 5);

      const bubble = new Container();
      const bubbleArt = new Graphics();
      const bubbleText = makeText('', 11, palette.fg);
      bubbleText.anchor.set(0.5);
      bubbleText.position.set(0, -47);
      bubble.addChild(bubbleArt, bubbleText);
      root.addChild(art, name, bubble);
      root.eventMode = 'static';
      root.cursor = 'pointer';
      root.on('pointertap', () => latest.current.onSelect(agent.id));
      root.on('pointerover', () => {
        const actor = actors.get(agent.id);
        if (actor) actor.hovered = true;
        const current = latest.current.run;
        const currentAgent = current.agents.find((item) => item.id === agent.id);
        const task: Task | undefined = currentAgent?.taskId
          ? current.tasks.find((item) => item.id === currentAgent.taskId)
          : undefined;
        if (currentAgent) {
          host!.title = [
            currentAgent.id === 'director' ? 'Byte' : currentAgent.name,
            currentAgent.status,
            currentAgent.activity,
            task?.title,
            currentAgent.error,
          ].filter(Boolean).join(' · ');
        }
      });
      root.on('pointerout', () => {
        const actor = actors.get(agent.id);
        if (actor) actor.hovered = false;
        host!.removeAttribute('title');
      });
      people.addChild(root);

      // Todos entran por la puerta; después, siempre interpolan su posición.
      return {
        root, art, name, bubble, bubbleArt, bubbleText, slot,
        x: 26, y: 202, phase: 0, facing: 1, moving: false, hovered: false,
      };
    }

    function targetFor(agent: Agent, actor: Actor, now: number): Point {
      const h = hash(agent.id);
      const meeting = meetings.get(agent.id);
      if (meeting && meeting.until > now) {
        return {
          x: 306 + (actor.slot % 4) * 51,
          y: actor.slot % 8 < 4 ? 126 : 200,
        };
      }

      const desk = deskPosition(actor.slot);
      if (agent.status === 'done') {
        return { x: 566 + (h % 5) * 23, y: 158 + ((h >>> 4) % 2) * 43 };
      }

      const active = agent.status === 'working';
      if (active && (agent.activity === 'reading' || agent.activity === 'searching')) {
        return { x: 45 + (h % 7) * 23, y: 175 + ((h >>> 5) % 2) * 19 };
      }
      if (agent.status === 'idle' || agent.status === 'cancelled') {
        return { x: desk.x + 57, y: desk.y + 65 };
      }
      return { x: desk.x + 16, y: desk.y + 58 };
    }

    function drawActor(agent: Agent, actor: Actor, now: number): void {
      const p = palette;
      const g = actor.art;
      const h = hash(agent.id);
      const hair = [p.fg, p.muted, p.line][h % 3];
      const shirt = [p.panel, p.line, p.muted][(h >>> 4) % 3];
      const meeting = meetings.get(agent.id);
      const inMeeting = Boolean(meeting && meeting.until > now);
      const workingAtDesk = agent.status === 'working' && !inMeeting && !actor.moving;
      const typing = workingAtDesk &&
        (agent.activity === 'writing' || agent.activity === 'terminal');
      const seated = !actor.moving && !inMeeting &&
        (typing || (agent.status === 'working' && agent.activity === 'thinking') ||
          agent.status === 'done');
      const stride = actor.moving ? Math.sin(actor.phase) * 3 : 0;
      const bob = actor.moving ? Math.round(Math.abs(Math.sin(actor.phase)) * 1) : 0;
      const lift = seated ? 3 : 0;

      g.clear();
      rect(g, -12, 0, 24, 3, p.line);

      if (latest.current.selected === agent.id || actor.hovered) {
        const color = latest.current.selected === agent.id ? p.fg : p.muted;
        rect(g, -17, -37, 8, 2, color);
        rect(g, -17, -37, 2, 9, color);
        rect(g, 9, -37, 8, 2, color);
        rect(g, 15, -37, 2, 9, color);
        rect(g, -17, 2, 8, 2, color);
        rect(g, 9, 2, 8, 2, color);
      }

      const y = lift - bob;
      if (agent.id === 'director') {
        rect(g, -10, -29 + y, 20, 24, p.fg);
        rect(g, -7, -34 + y, 14, 8, p.fg);
        rect(g, -6, -23 + y, 12, 17, p.bg);
        rect(g, -7, -29 + y, 5, 5, p.bg);
        rect(g, 2, -29 + y, 5, 5, p.bg);
        rect(g, -5 + actor.facing, -28 + y, 2, 2, p.fg);
        rect(g, 3 + actor.facing, -28 + y, 2, 2, p.fg);
        rect(g, -3, -23 + y, 6, 4, p.muted);
        rect(g, -13, -20 + y, 3, 12, p.line);
        rect(g, 10, -20 + y, 3, 12, p.line);
        rect(g, -3, -13 + y, 6, 3, statusColor(agent, p));
        rect(g, -10, -4 + Math.round(stride), 8, 4, p.muted);
        rect(g, 2, -4 - Math.round(stride), 8, 4, p.muted);
        rect(g, 0, -39 + y, 2, 5, p.line);
        rect(g, -1, -41 + y, 4, 3, p.fg);
      } else {
        rect(g, -7, -16 + y, 6, 14 - lift + Math.round(stride), p.fg);
        rect(g, 2, -16 + y, 6, 14 - lift - Math.round(stride), p.fg);
        rect(g, -9, -23 + y, 18, 14, p.fg);
        rect(g, -7, -22 + y, 14, 11, shirt);
        rect(g, -8, -34 + y, 16, 13, p.fg);
        rect(g, -6, -31 + y, 12, 10, p.bg);
        rect(g, -8, -35 + y, 16, 6, hair);
        rect(g, h % 2 ? -8 : 5, -30 + y, 3, 6, hair);
        rect(g, actor.facing > 0 ? 3 : -5, -27 + y, 2, 2, p.fg);
        rect(g, -2, -21 + y, 4, 3, p.bg);
        const hand = typing ? (Math.floor(now / 130) % 2) * 3 : 0;
        rect(g, -11, -21 + y - hand, 4, 10, p.line);
        rect(g, 8, -21 + y - (typing ? 3 - hand : 0), 4, 10, p.line);
        rect(g, 4, -18 + y, 2, 3, statusColor(agent, p));
      }

      if (typing) {
        rect(g, -16, -9, 32, 4, p.fg);
        rect(g, -13, -8, 26, 1, p.line);
      }

      actor.name.text = agent.id === 'director' ? 'Byte' : agent.name;
      actor.name.style.fill = p.fg;
      actor.name.style.fontSize = 10;
      if (actor.name.width > 130) {
        actor.name.style.fontSize = Math.max(6, 10 * 130 / actor.name.width);
      }

      let symbol = indicator(agent);
      // Las alertas reales tienen prioridad sobre el globo de conversación.
      const alert = ['waiting', 'blocked', 'error', 'paused', 'cancelled'].includes(agent.status);
      if (inMeeting && !actor.moving && !alert && meeting) {
        const text = meeting.message.text.replace(/\s+/g, ' ').trim();
        symbol = text.length > 24 ? `${text.slice(0, 23)}…` : text || '…';
      }

      actor.bubble.visible = Boolean(symbol);
      if (symbol) {
        actor.bubbleText.text = symbol;
        actor.bubbleText.style.fill = alert ? statusColor(agent, p) : p.fg;
        const bubbleWidth = Math.max(24, Math.ceil(actor.bubbleText.width) + 12);
        const bg = actor.bubbleArt;
        bg.clear();
        rect(bg, -bubbleWidth / 2 - 2, -58, bubbleWidth + 4, 23, p.fg);
        rect(bg, -bubbleWidth / 2, -56, bubbleWidth, 19, p.bg);
        rect(bg, -3, -35, 7, 4, p.fg);
        rect(bg, -1, -37, 3, 4, p.bg);
      }

      actor.root.position.set(Math.round(actor.x), Math.round(actor.y));
      actor.root.zIndex = Math.round(actor.y);
    }

    function clearRun(): void {
      for (const actor of actors.values()) actor.root.destroy({ children: true });
      actors.clear();
      slots.clear();
      meetings.clear();
      seenMessages.clear();
      nextSlot = 0;
      layoutDirty = true;
    }

    function frame(timestamp: number): void {
      if (disposed) return;
      raf = requestAnimationFrame(frame);
      if (document.hidden || timestamp - lastFrame < 1000 / 30) return;

      lastFrame = timestamp;
      const dt = lastSimulation ? Math.min((timestamp - lastSimulation) / 1000, 0.08) : 0;
      lastSimulation = timestamp;
      const now = Date.now();
      const current = latest.current.run;

      updatePalette();
      if (currentRunId !== current.id) {
        clearRun();
        currentRunId = current.id;
      }

      const ids = new Set(current.agents.map((agent) => agent.id));
      for (const [id, actor] of actors) {
        if (!ids.has(id)) {
          actor.root.destroy({ children: true });
          actors.delete(id);
          meetings.delete(id);
        }
      }

      for (const agent of current.agents) {
        if (!slots.has(agent.id)) {
          slots.set(agent.id, nextSlot++);
          layoutDirty = true;
        }
        if (!actors.has(agent.id)) {
          actors.set(agent.id, createActor(agent, slots.get(agent.id)!));
        }
      }

      for (const message of current.messages) {
        if (seenMessages.has(message.id)) continue;
        seenMessages.add(message.id);
        const age = now - message.at;
        if (!Number.isFinite(age) || age < 0 || age > 8000) continue;
        if (
          message.from === message.to ||
          message.from === 'user' || message.from === 'system' ||
          message.to === 'user' || message.to === 'system' ||
          !ids.has(message.from) || !ids.has(message.to)
        ) continue;

        const meeting: Meeting = {
          message,
          until: now + 6500,
        };
        for (const id of [message.from, message.to]) {
          const previous = meetings.get(id);
          if (!previous || previous.message.at <= message.at) meetings.set(id, meeting);
        }
      }

      for (const [id, meeting] of meetings) {
        if (meeting.until <= now) meetings.delete(id);
      }

      const nextHeight = Math.max(460, DESK_TOP + Math.ceil(nextSlot / COLUMNS) * ROW_HEIGHT + 18);
      if (nextHeight !== worldHeight) {
        worldHeight = nextHeight;
        layoutDirty = true;
      }

      if (layoutDirty) {
        drawScenery();
        fit();
        layoutDirty = false;
      }

      for (const agent of current.agents) {
        const actor = actors.get(agent.id)!;
        const target = targetFor(agent, actor, now);
        const dx = target.x - actor.x;
        const dy = target.y - actor.y;
        const distance = Math.hypot(dx, dy);
        const step = Math.min(distance, SPEED * dt);
        actor.moving = distance > 0.5;

        if (distance > 0 && step > 0) {
          actor.x += dx / distance * step;
          actor.y += dy / distance * step;
          if (Math.abs(dx) > 0.5) actor.facing = dx > 0 ? 1 : -1;
          actor.phase += step * 0.18;
        }
        drawActor(agent, actor, now);
      }

      app.renderer.background.color = palette.bg;
      app.render();
    }

    const resizeObserver = new ResizeObserver(() => {
      const bounds = host.getBoundingClientRect();
      width = Math.max(1, Math.floor(bounds.width));
      height = Math.max(1, Math.floor(bounds.height));
      if (initialized && !disposed) {
        app.renderer.resize(width, height);
        fit();
      }
    });
    resizeObserver.observe(host);

    function visibilityChanged(): void {
      lastSimulation = 0;
      lastFrame = 0;
    }
    document.addEventListener('visibilitychange', visibilityChanged);

    async function initialize(): Promise<void> {
      try {
        const bounds = host!.getBoundingClientRect();
        width = Math.max(1, Math.floor(bounds.width));
        height = Math.max(1, Math.floor(bounds.height));
        await app.init({
          width,
          height,
          antialias: false,
          autoStart: false,
          sharedTicker: false,
          resolution: Math.min(window.devicePixelRatio || 1, 2),
          autoDensity: true,
          backgroundAlpha: 1,
          roundPixels: true,
          preference: 'webgl',
        });

        if (disposed) {
          app.destroy(true, { children: true });
          return;
        }

        initialized = true;
        app.stop();
        app.canvas.style.display = 'block';
        app.canvas.style.width = '100%';
        app.canvas.style.height = '100%';
        app.canvas.style.imageRendering = 'pixelated';
        app.canvas.setAttribute('role', 'img');
        app.canvas.setAttribute(
          'aria-label',
          'Oficina de agentes. Seleccioná un personaje o usá los botones de agentes.',
        );
        host!.appendChild(app.canvas);
        people.sortableChildren = true;
        world.addChild(scenery, labels, people);
        app.stage.addChild(world);
        fit();
        raf = requestAnimationFrame(frame);
      } catch (error: unknown) {
        if (!disposed) {
          host!.setAttribute('data-error', 'No se pudo iniciar la vista gráfica.');
          console.error('OfficeView: error al iniciar PixiJS', error);
        }
        try {
          app.destroy(true, { children: true });
        } catch {
          // La inicialización puede haber fallado antes de crear el renderer.
        }
      }
    }

    void initialize();

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      resizeObserver.disconnect();
      document.removeEventListener('visibilitychange', visibilityChanged);
      if (initialized) app.destroy(true, { children: true });
      actors.clear();
      meetings.clear();
      slots.clear();
      seenMessages.clear();
      host.removeAttribute('title');
      host.removeAttribute('data-error');
    };
  }, []);

  return (
    <section className="vo-office" aria-label="Oficina del equipo">
      <style>{`
        .vo-office {
          width: 100%;
          height: 100%;
          min-width: 0;
          min-height: 0;
          display: flex;
          flex-direction: column;
          overflow: hidden;
          background: var(--bg);
          color: var(--fg);
          font-family: var(--font);
        }
        .vo-office-stage {
          position: relative;
          flex: 1 1 0;
          min-height: 0;
          min-width: 0;
          overflow: hidden;
          font-family: var(--font);
        }
        .vo-office-stage[data-error]::after {
          content: attr(data-error);
          position: absolute;
          inset: 0;
          display: grid;
          place-items: center;
          padding: 16px;
          color: var(--err);
          background: var(--bg);
          font-size: 12px;
        }
        .vo-office-footer {
          flex: 0 0 auto;
          border-top: 1px solid var(--line);
          background: var(--panel);
          padding: 7px 10px;
          font-size: 11px;
        }
        .vo-office-legend {
          display: flex;
          flex-wrap: wrap;
          gap: 5px 13px;
          color: var(--muted);
          line-height: 1.6;
        }
        .vo-office-legend b {
          color: var(--fg);
          font-weight: 600;
        }
        .vo-office-legend .vo-office-warning { color: var(--warn); }
        .vo-office-legend .vo-office-error { color: var(--err); }
        .vo-office-legend .vo-office-ok { color: var(--ok); }
        .vo-office-agents {
          display: flex;
          gap: 5px;
          overflow-x: auto;
          padding-top: 6px;
        }
        .vo-office-agent {
          flex: 0 0 auto;
          border: 1px solid var(--line);
          border-radius: 3px;
          padding: 3px 7px;
          font: inherit;
          color: var(--muted);
          background: var(--bg);
          cursor: pointer;
        }
        .vo-office-agent[aria-pressed="true"] {
          border-color: var(--fg);
          color: var(--fg);
        }
        .vo-office-agent:focus-visible {
          outline: 2px solid var(--fg);
          outline-offset: 2px;
        }
      `}</style>
      <div ref={hostRef} className="vo-office-stage" />
      <footer className="vo-office-footer">
        <div className="vo-office-legend" aria-label="Leyenda de indicadores">
          <span><b>…</b> pensando / conversación</span>
          <span><b className="vo-office-warning">?</b> esperando</span>
          <span><b className="vo-office-error">!</b> bloqueo / error</span>
          <span><b className="vo-office-warning">II</b> pausado</span>
          <span><b className="vo-office-ok">✓</b> terminado</span>
          <span><b>×</b> cancelado</span>
          <span>Teclado: writing / terminal</span>
          <span>Biblioteca: reading / searching</span>
          <span>De pie: disponible</span>
        </div>
        {run.agents.length > 0 && (
          <div className="vo-office-agents" aria-label="Seleccionar agente">
            {run.agents.map((agent) => (
              <button
                key={agent.id}
                type="button"
                className="vo-office-agent"
                aria-pressed={selected === agent.id}
                title={`${agent.status} · ${agent.activity}`}
                onClick={() => onSelect(agent.id)}
              >
                {agent.id === 'director' ? 'Byte' : agent.name}
              </button>
            ))}
          </div>
        )}
      </footer>
    </section>
  );
}
