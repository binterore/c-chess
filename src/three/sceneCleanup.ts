import * as THREE from 'three';

function disposeMaterial(material: THREE.Material, disposedMaterials: Set<THREE.Material>, disposedTextures: Set<THREE.Texture>): void {
  if (disposedMaterials.has(material)) return;
  disposedMaterials.add(material);

  const textureFields = ['map', 'alphaMap', 'aoMap', 'bumpMap', 'displacementMap', 'emissiveMap', 'envMap', 'lightMap', 'metalnessMap', 'normalMap', 'roughnessMap'] as const;
  const record = material as unknown as Record<string, unknown>;
  for (const field of textureFields) {
    const value = record[field];
    if (value instanceof THREE.Texture && !disposedTextures.has(value)) {
      disposedTextures.add(value);
      value.dispose();
    }
  }
  material.dispose();
}

export function disposeObject3D(object: THREE.Object3D): void {
  const disposedGeometries = new Set<THREE.BufferGeometry>();
  const disposedMaterials = new Set<THREE.Material>();
  const disposedTextures = new Set<THREE.Texture>();

  object.traverse((child) => {
    if (child instanceof THREE.Mesh || child instanceof THREE.Points || child instanceof THREE.Line) {
      if (child.geometry && !disposedGeometries.has(child.geometry)) {
        disposedGeometries.add(child.geometry);
        child.geometry.dispose();
      }
      const materials = Array.isArray(child.material) ? child.material : [child.material];
      for (const material of materials) {
        if (material) disposeMaterial(material, disposedMaterials, disposedTextures);
      }
    } else if (child instanceof THREE.Sprite) {
      if (child.material) disposeMaterial(child.material, disposedMaterials, disposedTextures);
    } else if (child instanceof THREE.Light) {
      const shadow = (child as THREE.DirectionalLight | THREE.SpotLight | THREE.PointLight).shadow;
      shadow?.map?.dispose();
    }
  });
}
