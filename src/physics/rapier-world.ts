import RAPIER from "@dimforge/rapier2d-deterministic-compat";

let rapierInitialized = false;

export async function ensureRapier(): Promise<typeof RAPIER> {
  if (!rapierInitialized) {
    await RAPIER.init();
    rapierInitialized = true;
  }
  return RAPIER;
}

export const PX_PER_METER = 100.0;

export interface BallBodySpec {
  x: number;
  y: number;
  vx?: number;
  vy?: number;
  radius: number;
  restitution?: number;
  friction?: number;
  density?: number;
  linearDamping?: number;
  userData?: unknown;
}

export interface BallBody {
  id: number;
  rigidBody: RAPIER.RigidBody;
  collider: RAPIER.Collider;
  radius: number;
  userData?: unknown;
}

export interface CollisionPair {
  handleA: number;
  handleB: number;
  started: boolean;
}

/**
 * Deterministic Rapier2D physics wrapper operating in pixel world coordinates
 * (internally scaled by PX_PER_METER = 100 for rock-solid solver precision).
 */
export class RapierWorld {
  readonly rapier: typeof RAPIER;
  readonly world: RAPIER.World;
  readonly eventQueue: RAPIER.EventQueue;
  private readonly balls = new Map<number, BallBody>();
  private readonly colliderToBall = new Map<number, BallBody>();
  private readonly wallHandles = new Set<number>();
  private nextBallId = 1;
  private freed = false;

  private constructor(rapier: typeof RAPIER, gx: number, gy: number) {
    this.rapier = rapier;
    this.world = new rapier.World({
      x: gx / PX_PER_METER,
      y: gy / PX_PER_METER,
    });
    this.world.timestep = 1 / 120;
    this.world.numSolverIterations = 4;
    this.world.numInternalPgsIterations = 1;
    this.eventQueue = new rapier.EventQueue(true);
  }

  static async create(gravityX = 0, gravityY = 980): Promise<RapierWorld> {
    const rapier = await ensureRapier();
    return new RapierWorld(rapier, gravityX, gravityY);
  }

  setTimestep(dt: number): void {
    this.world.timestep = dt;
  }

  /** Create a smooth circular containment wall made of `segments` thick capsules/segments. */
  addCircularRing(
    cx: number,
    cy: number,
    radius: number,
    segments = 64,
    thickness = 16,
    restitution = 0.85,
    friction = 0.08
  ): number[] {
    const R = this.rapier;
    const rb = this.world.createRigidBody(R.RigidBodyDesc.fixed());
    const handles: number[] = [];
    const halfT = thickness / (2 * PX_PER_METER);
    const rMeters = (radius + thickness * 0.5) / PX_PER_METER;
    const cxM = cx / PX_PER_METER;
    const cyM = cy / PX_PER_METER;

    for (let i = 0; i < segments; i++) {
      const a0 = (i / segments) * Math.PI * 2;
      const a1 = ((i + 1) / segments) * Math.PI * 2;
      const x0 = cxM + Math.cos(a0) * rMeters;
      const y0 = cyM + Math.sin(a0) * rMeters;
      const x1 = cxM + Math.cos(a1) * rMeters;
      const y1 = cyM + Math.sin(a1) * rMeters;
      const mx = (x0 + x1) * 0.5;
      const my = (y0 + y1) * 0.5;
      const segLen = Math.hypot(x1 - x0, y1 - y0);
      const angle = Math.atan2(y1 - y0, x1 - x0);

      const col = this.world.createCollider(
        R.ColliderDesc.cuboid(segLen * 0.52, halfT)
          .setTranslation(mx, my)
          .setRotation(angle)
          .setRestitution(restitution)
          .setFriction(friction)
          .setActiveEvents(R.ActiveEvents.COLLISION_EVENTS),
        rb
      );
      this.wallHandles.add(col.handle);
      handles.push(col.handle);
    }
    return handles;
  }

  /** Add a fixed thick wall segment in pixel coordinates. */
  addSegmentWall(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    thickness = 12,
    restitution = 0.82,
    friction = 0.08
  ): number {
    const R = this.rapier;
    const rb = this.world.createRigidBody(R.RigidBodyDesc.fixed());
    const x0M = x0 / PX_PER_METER;
    const y0M = y0 / PX_PER_METER;
    const x1M = x1 / PX_PER_METER;
    const y1M = y1 / PX_PER_METER;
    const mx = (x0M + x1M) * 0.5;
    const my = (y0M + y1M) * 0.5;
    const len = Math.hypot(x1M - x0M, y1M - y0M);
    const angle = Math.atan2(y1M - y0M, x1M - x0M);
    const col = this.world.createCollider(
      R.ColliderDesc.cuboid(Math.max(0.01, len * 0.5), thickness / (2 * PX_PER_METER))
        .setTranslation(mx, my)
        .setRotation(angle)
        .setRestitution(restitution)
        .setFriction(friction)
        .setActiveEvents(R.ActiveEvents.COLLISION_EVENTS),
      rb
    );
    this.wallHandles.add(col.handle);
    return col.handle;
  }

  /** Add a fixed circular peg/obstacle in pixel coordinates. */
  addStaticCircle(x: number, y: number, radius: number, restitution = 0.5, friction = 0.05): number {
    const R = this.rapier;
    const rb = this.world.createRigidBody(
      R.RigidBodyDesc.fixed().setTranslation(x / PX_PER_METER, y / PX_PER_METER)
    );
    const col = this.world.createCollider(
      R.ColliderDesc.ball(radius / PX_PER_METER)
        .setRestitution(restitution)
        .setFriction(friction)
        .setActiveEvents(R.ActiveEvents.COLLISION_EVENTS),
      rb
    );
    this.wallHandles.add(col.handle);
    return col.handle;
  }

  /** Create a kinematic rectangular body (e.g., hydraulic press piston head). */
  addKinematicBox(
    x: number,
    y: number,
    width: number,
    height: number,
    restitution = 0.55,
    friction = 0.1
  ): { rigidBody: RAPIER.RigidBody; collider: RAPIER.Collider } {
    const R = this.rapier;
    const rb = this.world.createRigidBody(
      R.RigidBodyDesc.kinematicPositionBased().setTranslation(
        x / PX_PER_METER,
        y / PX_PER_METER
      )
    );
    const col = this.world.createCollider(
      R.ColliderDesc.cuboid(width / (2 * PX_PER_METER), height / (2 * PX_PER_METER))
        .setRestitution(restitution)
        .setFriction(friction)
        .setActiveEvents(R.ActiveEvents.COLLISION_EVENTS),
      rb
    );
    this.wallHandles.add(col.handle);
    return { rigidBody: rb, collider: col };
  }

  moveKinematic(rb: RAPIER.RigidBody, x: number, y: number, rotationRad = 0): void {
    rb.setNextKinematicTranslation({ x: x / PX_PER_METER, y: y / PX_PER_METER });
    rb.setNextKinematicRotation(rotationRad);
  }

  addBall(spec: BallBodySpec): BallBody {
    const R = this.rapier;
    const rb = this.world.createRigidBody(
      R.RigidBodyDesc.dynamic()
        .setTranslation(spec.x / PX_PER_METER, spec.y / PX_PER_METER)
        .setLinvel((spec.vx ?? 0) / PX_PER_METER, (spec.vy ?? 0) / PX_PER_METER)
        .setLinearDamping(spec.linearDamping ?? 0.08)
        .setCcdEnabled(spec.radius >= 14)
    );
    const col = this.world.createCollider(
      R.ColliderDesc.ball(spec.radius / PX_PER_METER)
        .setRestitution(spec.restitution ?? 0.84)
        .setFriction(spec.friction ?? 0.08)
        .setDensity(spec.density ?? 1.0)
        .setActiveEvents(R.ActiveEvents.COLLISION_EVENTS),
      rb
    );
    const body: BallBody = {
      id: this.nextBallId++,
      rigidBody: rb,
      collider: col,
      radius: spec.radius,
      userData: spec.userData,
    };
    this.balls.set(body.id, body);
    this.colliderToBall.set(col.handle, body);
    return body;
  }

  removeBall(ball: BallBody): void {
    this.balls.delete(ball.id);
    this.colliderToBall.delete(ball.collider.handle);
    this.world.removeRigidBody(ball.rigidBody);
  }

  getBallPos(ball: BallBody): { x: number; y: number } {
    const t = ball.rigidBody.translation();
    return { x: t.x * PX_PER_METER, y: t.y * PX_PER_METER };
  }

  getBallVel(ball: BallBody): { vx: number; vy: number } {
    const v = ball.rigidBody.linvel();
    return { vx: v.x * PX_PER_METER, vy: v.y * PX_PER_METER };
  }

  setBallVel(ball: BallBody, vx: number, vy: number): void {
    ball.rigidBody.setLinvel({ x: vx / PX_PER_METER, y: vy / PX_PER_METER }, true);
  }

  setBallPos(ball: BallBody, x: number, y: number): void {
    ball.rigidBody.setTranslation({ x: x / PX_PER_METER, y: y / PX_PER_METER }, true);
  }

  /** Replace ball collider radius cleanly (e.g. after splitting). */
  resizeBall(ball: BallBody, newRadius: number): void {
    const R = this.rapier;
    const oldHandle = ball.collider.handle;
    const rest = ball.collider.restitution();
    const fric = ball.collider.friction();
    this.colliderToBall.delete(oldHandle);
    this.world.removeCollider(ball.collider, true);
    const nextCol = this.world.createCollider(
      R.ColliderDesc.ball(newRadius / PX_PER_METER)
        .setRestitution(rest)
        .setFriction(fric)
        .setDensity(1.0)
        .setActiveEvents(R.ActiveEvents.COLLISION_EVENTS),
      ball.rigidBody
    );
    ball.collider = nextCol;
    ball.radius = newRadius;
    this.colliderToBall.set(nextCol.handle, ball);
  }

  allBalls(): BallBody[] {
    return [...this.balls.values()];
  }

  isWallHandle(handle: number): boolean {
    return this.wallHandles.has(handle);
  }

  getBallByCollider(handle: number): BallBody | undefined {
    return this.colliderToBall.get(handle);
  }

  step(dt: number): CollisionPair[] {
    this.world.timestep = dt;
    this.world.step(this.eventQueue);
    const pairs: CollisionPair[] = [];
    this.eventQueue.drainCollisionEvents((h1, h2, started) => {
      pairs.push({ handleA: h1, handleB: h2, started });
    });
    return pairs;
  }

  free(): void {
    if (!this.freed) {
      this.freed = true;
      this.eventQueue.free();
      this.world.free();
    }
  }
}
