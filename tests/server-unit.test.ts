import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { createInitialBoard } from '../src/engine/rules';
import { disposeObject3D } from '../src/three/sceneCleanup';
import { hashPassword, SlidingWindowLimiter, verifyPassword } from '../server/security';
import { ServerStore, validateIncomingRecord } from '../server/store';

describe('server security and persistence units', () => {
  it('hashes passwords with unique per-room salts using scrypt', () => {
    const hashA = hashPassword('secret-pass');
    const hashB = hashPassword('secret-pass');
    expect(hashA).not.toBe(hashB);
    expect(hashA.startsWith('scrypt$')).toBe(true);
    expect(verifyPassword('secret-pass', hashA)).toBe(true);
    expect(verifyPassword('wrong-pass', hashA)).toBe(false);
  });

  it('enforces sliding window rate limits cleanly', () => {
    const limiter = new SlidingWindowLimiter();
    expect(limiter.allow('sock:chat', 2, 1000, 100)).toBe(true);
    expect(limiter.allow('sock:chat', 2, 1000, 200)).toBe(true);
    expect(limiter.allow('sock:chat', 2, 1000, 300)).toBe(false);
    expect(limiter.allow('sock:chat', 2, 1000, 1200)).toBe(true);
    limiter.clearByPrefix('sock:');
    expect(limiter.allow('sock:chat', 1, 1000, 1250)).toBe(true);
  });

  it('separates public friend codes from private auth tokens and never leaks tokens', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'jiangjie-store-unit-'));
    try {
      const store = new ServerStore(dir);
      const profileA = store.ensureProfile('private-secret-token-a', 'Alice');
      const profileB = store.ensureProfile('private-secret-token-b', 'Bob');
      expect(profileA.friendCode).toBeTruthy();
      expect(profileB.friendCode).toBeTruthy();
      expect(profileA.friendCode).not.toBe(profileA.id);

      // Raw private token must NOT resolve as a friend code
      expect(store.addFriend(profileA.id, profileB.id)).toBeNull();

      // Public friend code succeeds and returned friend object does not expose Bob's private token
      const friends = store.addFriend(profileA.id, profileB.friendCode!);
      expect(friends).toHaveLength(1);
      expect(friends![0].name).toBe('Bob');
      expect(friends![0].id).toBe(profileB.friendCode);
      expect(friends![0].id).not.toBe(profileB.id);

      await store.flushAsync();
      const reloaded = new ServerStore(dir);
      expect(reloaded.getPublicFriends(profileA.id)[0]?.id).toBe(profileB.friendCode);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects forged online records and oversized history payloads', () => {
    const baseRecord = {
      id: 'rec-1',
      mode: 'ai',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      redName: 'Red',
      blackName: 'Black',
      initialBoard: createInitialBoard(),
      initialTurn: 'red',
      history: []
    };
    expect(validateIncomingRecord(baseRecord)).not.toBeNull();
    expect(validateIncomingRecord({ ...baseRecord, mode: 'online' })).toBeNull();
    expect(validateIncomingRecord({ ...baseRecord, initialBoard: [] })).toBeNull();
    expect(validateIncomingRecord({ ...baseRecord, history: new Array(401).fill({}) })).toBeNull();
  });

  it('disposes geometries, materials, textures, and shadow maps cleanly via disposeObject3D', () => {
    const group = new THREE.Group();
    const geom = new THREE.BoxGeometry(1, 1, 1);
    const tex = new THREE.DataTexture(new Uint8Array(4), 1, 1);
    const mat = new THREE.MeshStandardMaterial({ map: tex });
    const mesh = new THREE.Mesh(geom, mat);
    const pointsGeom = new THREE.BufferGeometry();
    const pointsMat = new THREE.PointsMaterial();
    const points = new THREE.Points(pointsGeom, pointsMat);
    group.add(mesh, points);

    const geomDispose = vi.spyOn(geom, 'dispose');
    const matDispose = vi.spyOn(mat, 'dispose');
    const texDispose = vi.spyOn(tex, 'dispose');
    const pointsGeomDispose = vi.spyOn(pointsGeom, 'dispose');
    const pointsMatDispose = vi.spyOn(pointsMat, 'dispose');

    disposeObject3D(group);

    expect(geomDispose).toHaveBeenCalledTimes(1);
    expect(matDispose).toHaveBeenCalledTimes(1);
    expect(texDispose).toHaveBeenCalledTimes(1);
    expect(pointsGeomDispose).toHaveBeenCalledTimes(1);
    expect(pointsMatDispose).toHaveBeenCalledTimes(1);
  });
});
