import path from 'node:path'
import {BLOCKBENCH_FORMATS, type BlockbenchAction, type BlockbenchAssetMetadata, type BlockbenchCommand, type BlockbenchFace, type BlockbenchVector3} from '../../../../src/shared/blockbench'

export function validateAssetMetadata(value: BlockbenchAssetMetadata): BlockbenchAssetMetadata {
  if (!isRecord(value) || !['GENERATED', 'REFINED', 'MANUAL'].includes(String(value.source))) throw new Error('Blockbench asset metadata source is invalid')
  const boundedFields: Array<[keyof BlockbenchAssetMetadata, number]> = [['intentHash', 128], ['generatedAt', 64], ['refinedFrom', 128]]
  for (const [key, max] of boundedFields) {
    const item = value[key]
    if (item !== undefined && (typeof item !== 'string' || item.length > max)) throw new Error(`Blockbench asset metadata ${key} is invalid`)
  }
  if (value.intentHash !== undefined && !/^[a-f0-9]{64}$/.test(value.intentHash)) throw new Error('Blockbench asset metadata intentHash is invalid')
  return {
    source: value.source,
    ...(value.intentHash ? {intentHash: value.intentHash} : {}),
    ...(value.generatedAt ? {generatedAt: value.generatedAt} : {}),
    ...(value.refinedFrom ? {refinedFrom: value.refinedFrom} : {})
  }
}

export function normalizeBlockbenchPath(value: unknown, extensions: string[], label: string): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 240) throw new Error(`Invalid ${label} path`)
  const normalized = value.replaceAll('\\', '/')
  const root = normalized.split('/')[0].toLowerCase()
  if (
    path.posix.isAbsolute(normalized) ||
    normalized.split('/').includes('..') ||
    normalized.includes('\0') ||
    ['.git', '.modmind', 'node_modules', 'build', '.gradle'].includes(root) ||
    !extensions.some((extension) => normalized.toLowerCase().endsWith(extension))
  ) {
    throw new Error(`${label} path must be a safe project-relative ${extensions.join(' / ')} path`)
  }
  return normalized
}

export function validateAction(input: BlockbenchAction): BlockbenchAction {
  if (!isRecord(input) || typeof input.type !== 'string') throw new Error('Invalid Blockbench action')

  if (input.type === 'new-model') {
    assertOnlyKeys(input, ['type', 'format', 'name', 'textureWidth', 'textureHeight'])
    if (!BLOCKBENCH_FORMATS.includes(input.format as (typeof BLOCKBENCH_FORMATS)[number])) {
      throw new Error('Unsupported Blockbench format')
    }
    assertName(input.name, 'model name')
    assertOptionalTextureSize(input.textureWidth)
    assertOptionalTextureSize(input.textureHeight)
    return input as unknown as BlockbenchAction
  }

  if (input.type === 'add-cube') {
    assertOnlyKeys(input, ['type', 'name', 'from', 'to', 'origin', 'rotation', 'inflate', 'textureUuid', 'textureName', 'parentGroupUuid', 'parentGroupName'])
    assertName(input.name, 'cube name')
    assertVector(input.from, 'from', -1024, 1024)
    assertVector(input.to, 'to', -1024, 1024)
    if ((input.from as number[]).some((value, index) => value >= (input.to as number[])[index])) {
      throw new Error('Every cube from coordinate must be smaller than its to coordinate')
    }
    if (input.origin !== undefined) assertVector(input.origin, 'origin', -1024, 1024)
    if (input.rotation !== undefined) assertVector(input.rotation, 'rotation', -360, 360)
    if (input.inflate !== undefined) assertNumber(input.inflate, 'inflate', -64, 64)
    if (input.textureUuid !== undefined) assertIdentifier(input.textureUuid, 'texture UUID')
    if (input.textureName !== undefined) assertName(input.textureName, 'texture name')
    if (input.parentGroupUuid !== undefined) assertIdentifier(input.parentGroupUuid, 'parent group UUID')
    if (input.parentGroupName !== undefined) assertName(input.parentGroupName, 'parent group name')
    return input as unknown as BlockbenchAction
  }

  if (input.type === 'add-group') {
    assertOnlyKeys(input, ['type', 'name', 'origin', 'rotation', 'parentGroupUuid', 'parentGroupName'])
    assertName(input.name, 'group name')
    if (input.origin !== undefined) assertVector(input.origin, 'origin', -1024, 1024)
    if (input.rotation !== undefined) assertVector(input.rotation, 'rotation', -360, 360)
    if (input.parentGroupUuid !== undefined) assertIdentifier(input.parentGroupUuid, 'parent group UUID')
    if (input.parentGroupName !== undefined) assertName(input.parentGroupName, 'parent group name')
    return input as unknown as BlockbenchAction
  }

  if (input.type === 'update-cube') {
    assertOnlyKeys(input, ['type', 'cubeUuid', 'cubeName', 'from', 'to', 'origin', 'rotation', 'inflate'])
    if (input.cubeUuid === undefined && input.cubeName === undefined) throw new Error('update-cube requires cubeUuid or cubeName')
    if (input.cubeUuid !== undefined) assertIdentifier(input.cubeUuid, 'cube UUID')
    if (input.cubeName !== undefined) assertName(input.cubeName, 'cube name')
    if (input.from !== undefined) assertVector(input.from, 'from', -1024, 1024)
    if (input.to !== undefined) assertVector(input.to, 'to', -1024, 1024)
    if (input.from !== undefined && input.to !== undefined && input.from.some((value, index) => value >= input.to![index])) throw new Error('Every cube from coordinate must be smaller than its to coordinate')
    if (input.origin !== undefined) assertVector(input.origin, 'origin', -1024, 1024)
    if (input.rotation !== undefined) assertVector(input.rotation, 'rotation', -360, 360)
    if (input.inflate !== undefined) assertNumber(input.inflate, 'inflate', -64, 64)
    if ([input.from, input.to, input.origin, input.rotation, input.inflate].every((value) => value === undefined)) throw new Error('update-cube has no changes')
    return input as unknown as BlockbenchAction
  }

  if (input.type === 'update-group') {
    assertOnlyKeys(input, ['type', 'groupUuid', 'groupName', 'origin', 'rotation'])
    if (input.groupUuid === undefined && input.groupName === undefined) throw new Error('update-group requires groupUuid or groupName')
    if (input.groupUuid !== undefined) assertIdentifier(input.groupUuid, 'group UUID')
    if (input.groupName !== undefined) assertName(input.groupName, 'group name')
    if (input.origin !== undefined) assertVector(input.origin, 'origin', -1024, 1024)
    if (input.rotation !== undefined) assertVector(input.rotation, 'rotation', -360, 360)
    if (input.origin === undefined && input.rotation === undefined) throw new Error('update-group has no changes')
    return input as unknown as BlockbenchAction
  }

  if (input.type === 'add-mesh') {
    assertOnlyKeys(input, ['type', 'name', 'vertices', 'faces', 'origin', 'rotation', 'shading', 'parentGroupUuid', 'parentGroupName'])
    assertName(input.name, 'mesh name')
    validateMeshTopology(input.vertices, input.faces, true)
    if (input.origin !== undefined) assertVector(input.origin, 'mesh origin', -1024, 1024)
    if (input.rotation !== undefined) assertVector(input.rotation, 'mesh rotation', -360, 360)
    if (input.shading !== undefined && !['flat', 'smooth'].includes(String(input.shading))) throw new Error('Mesh shading is invalid')
    if (input.parentGroupUuid !== undefined) assertIdentifier(input.parentGroupUuid, 'mesh parent UUID')
    if (input.parentGroupName !== undefined) assertName(input.parentGroupName, 'mesh parent name')
    return input as unknown as BlockbenchAction
  }

  if (input.type === 'update-mesh') {
    assertOnlyKeys(input, ['type', 'meshUuid', 'meshName', 'vertices', 'faces', 'origin', 'rotation', 'shading'])
    if (input.meshUuid === undefined && input.meshName === undefined) throw new Error('update-mesh requires meshUuid or meshName')
    if (input.meshUuid !== undefined) assertIdentifier(input.meshUuid, 'mesh UUID')
    if (input.meshName !== undefined) assertName(input.meshName, 'mesh name')
    if (input.vertices !== undefined) validateMeshVertices(input.vertices)
    if (input.faces !== undefined) validateMeshFaces(input.faces, input.vertices)
    if (input.faces !== undefined && input.vertices === undefined) {
      throw new Error('Replacing mesh faces also requires the complete vertex map')
    }
    if (input.origin !== undefined) assertVector(input.origin, 'mesh origin', -1024, 1024)
    if (input.rotation !== undefined) assertVector(input.rotation, 'mesh rotation', -360, 360)
    if (input.shading !== undefined && !['flat', 'smooth'].includes(String(input.shading))) throw new Error('Mesh shading is invalid')
    if ([input.vertices, input.faces, input.origin, input.rotation, input.shading].every((value) => value === undefined)) throw new Error('update-mesh has no changes')
    return input as unknown as BlockbenchAction
  }

  if (input.type === 'delete-elements') {
    assertOnlyKeys(input, ['type', 'elementUuids'])
    if (!Array.isArray(input.elementUuids) || input.elementUuids.length < 1 || input.elementUuids.length > 256) {
      throw new Error('delete-elements requires 1 to 256 element UUIDs')
    }
    input.elementUuids.forEach((uuid) => assertIdentifier(uuid, 'element UUID'))
    if (new Set(input.elementUuids).size !== input.elementUuids.length) throw new Error('delete-elements contains duplicate UUIDs')
    return input as unknown as BlockbenchAction
  }

  if (input.type === 'duplicate-element') {
    assertOnlyKeys(input, ['type', 'elementUuid', 'name', 'offset', 'parentGroupUuid', 'parentGroupName'])
    assertIdentifier(input.elementUuid, 'element UUID')
    assertName(input.name, 'duplicate name')
    if (input.offset !== undefined) assertVector(input.offset, 'duplicate offset', -1024, 1024)
    if (input.parentGroupUuid !== undefined) assertIdentifier(input.parentGroupUuid, 'duplicate parent UUID')
    if (input.parentGroupName !== undefined) assertName(input.parentGroupName, 'duplicate parent name')
    return input as unknown as BlockbenchAction
  }

  if (input.type === 'rename-element') {
    assertOnlyKeys(input, ['type', 'elementUuid', 'name'])
    assertIdentifier(input.elementUuid, 'element UUID')
    assertName(input.name, 'element name')
    return input as unknown as BlockbenchAction
  }

  if (input.type === 'reparent-element') {
    assertOnlyKeys(input, ['type', 'elementUuid', 'parentGroupUuid', 'parentGroupName', 'root'])
    assertIdentifier(input.elementUuid, 'element UUID')
    if (input.parentGroupUuid !== undefined) assertIdentifier(input.parentGroupUuid, 'parent UUID')
    if (input.parentGroupName !== undefined) assertName(input.parentGroupName, 'parent name')
    if (input.root !== undefined && typeof input.root !== 'boolean') throw new Error('reparent-element root must be boolean')
    const hasParent = input.parentGroupUuid !== undefined || input.parentGroupName !== undefined
    if ((input.root === true) === hasParent) throw new Error('reparent-element requires either root or one parent reference')
    return input as unknown as BlockbenchAction
  }

  if (input.type === 'update-cube-faces') {
    assertOnlyKeys(input, ['type', 'cubeUuid', 'cubeName', 'faces'])
    if (input.cubeUuid === undefined && input.cubeName === undefined) throw new Error('update-cube-faces requires cubeUuid or cubeName')
    if (input.cubeUuid !== undefined) assertIdentifier(input.cubeUuid, 'cube UUID')
    if (input.cubeName !== undefined) assertName(input.cubeName, 'cube name')
    if (!isRecord(input.faces) || Object.keys(input.faces).length < 1) throw new Error('update-cube-faces requires at least one face')
    const faceNames = new Set<BlockbenchFace>(['north', 'east', 'south', 'west', 'up', 'down'])
    for (const [faceName, update] of Object.entries(input.faces)) {
      if (!faceNames.has(faceName as BlockbenchFace) || !isRecord(update)) throw new Error('Cube face update is invalid')
      assertOnlyKeys(update, ['uv', 'rotation', 'textureUuid', 'textureName', 'enabled'])
      if (update.uv !== undefined) {
        if (!Array.isArray(update.uv) || update.uv.length !== 4) throw new Error('Cube face UV must have four coordinates')
        update.uv.forEach((coordinate) => assertNumber(coordinate, 'cube face UV', -1024, 1024))
      }
      if (update.rotation !== undefined && ![0, 90, 180, 270].includes(Number(update.rotation))) throw new Error('Cube face rotation is invalid')
      if (update.textureUuid !== undefined) assertIdentifier(update.textureUuid, 'face texture UUID')
      if (update.textureName !== undefined) assertName(update.textureName, 'face texture name')
      if (update.enabled !== undefined && typeof update.enabled !== 'boolean') throw new Error('Cube face enabled must be boolean')
      if (Object.keys(update).length < 1) throw new Error('Cube face update has no changes')
    }
    return input as unknown as BlockbenchAction
  }

  if (input.type === 'paint-texture') {
    assertOnlyKeys(input, ['type', 'textureUuid', 'textureName', 'rectangles', 'strokes', 'paletteMap'])
    if (input.textureUuid === undefined && input.textureName === undefined) throw new Error('paint-texture requires textureUuid or textureName')
    if (input.textureUuid !== undefined) assertIdentifier(input.textureUuid, 'texture UUID')
    if (input.textureName !== undefined) assertName(input.textureName, 'texture name')
    if (input.rectangles !== undefined) validateTextureRectangles(input.rectangles, undefined, undefined, 512)
    if (input.strokes !== undefined) {
      if (!Array.isArray(input.strokes) || input.strokes.length > 256) throw new Error('Texture strokes must contain at most 256 entries')
      let pointCount = 0
      for (const stroke of input.strokes) {
        if (!isRecord(stroke)) throw new Error('Texture stroke must be an object')
        assertOnlyKeys(stroke, ['points', 'color', 'size'])
        if (!Array.isArray(stroke.points) || stroke.points.length < 1 || stroke.points.length > 2048) throw new Error('Texture stroke must contain 1 to 2048 points')
        pointCount += stroke.points.length
        if (pointCount > 8192) throw new Error('Texture strokes contain too many points')
        stroke.points.forEach((point) => assertVector2(point, 'texture stroke point', 0, 1024))
        assertColor(stroke.color, 'texture stroke color')
        if (stroke.size !== undefined) assertNumber(stroke.size, 'texture stroke size', 1, 128)
      }
    }
    if (input.paletteMap !== undefined) {
      if (!isRecord(input.paletteMap) || Object.keys(input.paletteMap).length > 64) throw new Error('Texture palette map must contain at most 64 colors')
      for (const [from, to] of Object.entries(input.paletteMap)) {
        assertColor(from, 'source palette color')
        assertColor(to, 'target palette color')
      }
    }
    const changeCount = (input.rectangles?.length ?? 0) + (input.strokes?.length ?? 0) + Object.keys(input.paletteMap ?? {}).length
    if (changeCount < 1) throw new Error('paint-texture has no changes')
    return input as unknown as BlockbenchAction
  }

  if (input.type === 'auto-unwrap-mesh') {
    assertOnlyKeys(input, ['type', 'meshUuid', 'meshName', 'textureWidth', 'textureHeight', 'padding'])
    if (input.meshUuid === undefined && input.meshName === undefined) throw new Error('auto-unwrap-mesh requires meshUuid or meshName')
    if (input.meshUuid !== undefined) assertIdentifier(input.meshUuid, 'mesh UUID')
    if (input.meshName !== undefined) assertName(input.meshName, 'mesh name')
    if (input.textureWidth !== undefined) assertTextureSize(input.textureWidth, 'unwrap texture width')
    if (input.textureHeight !== undefined) assertTextureSize(input.textureHeight, 'unwrap texture height')
    if (input.padding !== undefined) assertNumber(input.padding, 'unwrap padding', 0, 64)
    return input as unknown as BlockbenchAction
  }

  if (input.type === 'add-armature') {
    assertOnlyKeys(input, ['type', 'name', 'origin'])
    assertName(input.name, 'armature name')
    if (input.origin !== undefined) assertVector(input.origin, 'armature origin', -1024, 1024)
    return input as unknown as BlockbenchAction
  }

  if (input.type === 'add-bone') {
    assertOnlyKeys(input, ['type', 'name', 'armatureUuid', 'armatureName', 'parentBoneUuid', 'parentBoneName', 'origin', 'rotation'])
    assertName(input.name, 'bone name')
    if (input.armatureUuid !== undefined) assertIdentifier(input.armatureUuid, 'armature UUID')
    if (input.armatureName !== undefined) assertName(input.armatureName, 'armature name')
    if (input.parentBoneUuid !== undefined) assertIdentifier(input.parentBoneUuid, 'parent bone UUID')
    if (input.parentBoneName !== undefined) assertName(input.parentBoneName, 'parent bone name')
    const armatureRef = input.armatureUuid !== undefined || input.armatureName !== undefined
    const boneRef = input.parentBoneUuid !== undefined || input.parentBoneName !== undefined
    if (armatureRef === boneRef) throw new Error('add-bone requires either an armature or a parent bone reference')
    if (input.origin !== undefined) assertVector(input.origin, 'bone origin', -1024, 1024)
    if (input.rotation !== undefined) assertVector(input.rotation, 'bone rotation', -360, 360)
    return input as unknown as BlockbenchAction
  }

  if (input.type === 'set-vertex-weights') {
    assertOnlyKeys(input, ['type', 'meshUuid', 'meshName', 'weights'])
    if (input.meshUuid === undefined && input.meshName === undefined) throw new Error('set-vertex-weights requires meshUuid or meshName')
    if (input.meshUuid !== undefined) assertIdentifier(input.meshUuid, 'mesh UUID')
    if (input.meshName !== undefined) assertName(input.meshName, 'mesh name')
    if (!isRecord(input.weights) || Object.keys(input.weights).length < 1 || Object.keys(input.weights).length > 4096) throw new Error('Vertex weights must contain 1 to 4096 vertices')
    for (const [vertex, entries] of Object.entries(input.weights)) {
      assertIdentifier(vertex, 'mesh vertex')
      if (!Array.isArray(entries) || entries.length < 1 || entries.length > 4) throw new Error('Each vertex requires 1 to 4 bone weights')
      const refs = new Set<string>()
      for (const entry of entries) {
        if (!isRecord(entry)) throw new Error('Vertex weight must be an object')
        assertOnlyKeys(entry, ['boneUuid', 'boneName', 'weight'])
        if (entry.boneUuid === undefined && entry.boneName === undefined) throw new Error('Vertex weight requires a bone reference')
        if (entry.boneUuid !== undefined) assertIdentifier(entry.boneUuid, 'bone UUID')
        if (entry.boneName !== undefined) assertName(entry.boneName, 'bone name')
        assertNumber(entry.weight, 'vertex weight', Number.EPSILON, 1)
        const ref = String(entry.boneUuid ?? entry.boneName)
        if (refs.has(ref)) throw new Error('Vertex contains duplicate bone weights')
        refs.add(ref)
      }
    }
    return input as unknown as BlockbenchAction
  }

  if (input.type === 'add-locator') {
    assertOnlyKeys(input, ['type', 'name', 'position', 'parentGroupUuid', 'parentGroupName'])
    assertName(input.name, 'locator name')
    assertVector(input.position, 'locator position', -1024, 1024)
    if (input.parentGroupUuid !== undefined) assertIdentifier(input.parentGroupUuid, 'locator parent UUID')
    if (input.parentGroupName !== undefined) assertName(input.parentGroupName, 'locator parent name')
    return input as unknown as BlockbenchAction
  }

  if (input.type === 'add-ik-target') {
    assertOnlyKeys(input, ['type', 'name', 'position', 'targetGroupUuid', 'targetGroupName', 'sourceGroupUuid', 'sourceGroupName', 'lockRotation'])
    assertName(input.name, 'IK target name')
    assertVector(input.position, 'IK target position', -1024, 1024)
    if (input.targetGroupUuid !== undefined) assertIdentifier(input.targetGroupUuid, 'IK target UUID')
    if (input.targetGroupName !== undefined) assertName(input.targetGroupName, 'IK target name')
    if (input.sourceGroupUuid !== undefined) assertIdentifier(input.sourceGroupUuid, 'IK source UUID')
    if (input.sourceGroupName !== undefined) assertName(input.sourceGroupName, 'IK source name')
    if (input.targetGroupUuid === undefined && input.targetGroupName === undefined) throw new Error('add-ik-target requires a target reference')
    if (input.sourceGroupUuid === undefined && input.sourceGroupName === undefined) throw new Error('add-ik-target requires a source reference')
    if (input.lockRotation !== undefined && typeof input.lockRotation !== 'boolean') throw new Error('IK rotation lock must be boolean')
    return input as unknown as BlockbenchAction
  }

  if (input.type === 'set-asset-metadata') {
    assertOnlyKeys(input, ['type', 'metadata'])
    validateAssetMetadata(input.metadata)
    return input as unknown as BlockbenchAction
  }

  if (input.type === 'add-animation') {
    assertOnlyKeys(input, ['type', 'name', 'length', 'loop', 'snapping'])
    assertName(input.name, 'animation name')
    assertNumber(input.length, 'animation length', Number.EPSILON, 3600)
    if (input.loop !== undefined && !['once', 'loop', 'hold'].includes(String(input.loop))) throw new Error('Animation loop mode is invalid')
    if (input.snapping !== undefined && (!Number.isInteger(input.snapping) || input.snapping < 1 || input.snapping > 120)) throw new Error('Animation snapping must be an integer from 1 to 120')
    return input as unknown as BlockbenchAction
  }

  if (input.type === 'add-keyframe') {
    assertOnlyKeys(input, ['type', 'animationUuid', 'animationName', 'groupUuid', 'groupName', 'channel', 'time', 'value', 'interpolation'])
    const uuids = input.animationUuid !== undefined && input.groupUuid !== undefined
    const names = input.animationName !== undefined && input.groupName !== undefined
    if (!uuids && !names) throw new Error('Animation and group must be referenced by UUIDs or names')
    if (input.animationUuid !== undefined) assertIdentifier(input.animationUuid, 'animation UUID')
    if (input.animationName !== undefined) assertName(input.animationName, 'animation name')
    if (input.groupUuid !== undefined) assertIdentifier(input.groupUuid, 'group UUID')
    if (input.groupName !== undefined) assertName(input.groupName, 'group name')
    if (!['rotation', 'position', 'scale'].includes(String(input.channel))) throw new Error('Animation channel is invalid')
    assertNumber(input.time, 'keyframe time', 0, 3600)
    assertVector(input.value, 'keyframe value', -1024, 1024)
    if (input.interpolation !== undefined && !['linear', 'catmullrom', 'step', 'bezier'].includes(String(input.interpolation))) throw new Error('Keyframe interpolation is invalid')
    return input as unknown as BlockbenchAction
  }

  if (input.type === 'create-texture') {
    assertOnlyKeys(input, ['type', 'name', 'width', 'height', 'dataUrl', 'fill', 'rectangles'])
    assertName(input.name, 'texture name')
    assertTextureSize(input.width, 'texture width')
    assertTextureSize(input.height, 'texture height')
    if (input.dataUrl !== undefined) {
      if (typeof input.dataUrl !== 'string' || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(input.dataUrl)) {
        throw new Error('Texture data must be a base64 PNG data URL')
      }
      if (input.dataUrl.length > 8 * 1024 * 1024) throw new Error('Texture data exceeds 8 MiB')
    }
    if (input.fill !== undefined && (typeof input.fill !== 'string' || !/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(input.fill))) {
      throw new Error('Texture fill must be #RRGGBB or #RRGGBBAA')
    }
    if (input.rectangles !== undefined) validateTextureRectangles(input.rectangles, input.width, input.height, 256)
    return input as unknown as BlockbenchAction
  }

  if (input.type === 'set-cube-texture') {
    assertOnlyKeys(input, ['type', 'cubeUuid', 'textureUuid', 'cubeName', 'textureName', 'faces'])
    const hasUuids = input.cubeUuid !== undefined && input.textureUuid !== undefined
    const hasNames = input.cubeName !== undefined && input.textureName !== undefined
    if (!hasUuids && !hasNames) throw new Error('Cube and texture must be referenced by UUIDs or names')
    if (input.cubeUuid !== undefined) assertIdentifier(input.cubeUuid, 'cube UUID')
    if (input.textureUuid !== undefined) assertIdentifier(input.textureUuid, 'texture UUID')
    if (input.cubeName !== undefined) assertName(input.cubeName, 'cube name')
    if (input.textureName !== undefined) assertName(input.textureName, 'texture name')
    if (input.faces !== undefined) {
      const allowed = new Set<BlockbenchFace>(['north', 'east', 'south', 'west', 'up', 'down'])
      if (!Array.isArray(input.faces) || input.faces.length > 6 || !input.faces.every((face) => allowed.has(face as BlockbenchFace))) {
        throw new Error('Invalid cube face list')
      }
      if (new Set(input.faces).size !== input.faces.length) throw new Error('Cube face list contains duplicates')
    }
    return input as unknown as BlockbenchAction
  }

  if (input.type === 'save-project') {
    assertOnlyKeys(input, ['type', 'relativePath'])
    return { type: input.type, relativePath: normalizeBlockbenchPath(input.relativePath, ['.bbmodel'], 'Blockbench project') }
  }

  if (input.type === 'export-model') {
    assertOnlyKeys(input, ['type', 'relativePath'])
    return { type: input.type, relativePath: normalizeBlockbenchPath(input.relativePath, ['.geo.json', '.json', '.java'], 'Blockbench export') }
  }

  if (input.type === 'run-command') {
    assertOnlyKeys(input, ['type', 'command'])
    const commands = new Set<BlockbenchCommand>([
      'undo',
      'redo',
      'frame-all',
      'toggle-grid',
      'toggle-animate',
      'mode-edit',
      'mode-paint',
      'mode-animate',
      'open-project',
      'save-project-dialog'
    ])
    if (typeof input.command !== 'string' || !commands.has(input.command as BlockbenchCommand)) {
      throw new Error('Unsupported Blockbench command')
    }
    return input as unknown as BlockbenchAction
  }

  if (input.type === 'save-texture') {
    assertOnlyKeys(input, ['type', 'relativePath', 'textureUuid', 'textureName'])
    const normalized = normalizeBlockbenchPath(input.relativePath, ['.png'], 'Blockbench texture')
    if (input.textureUuid === undefined && input.textureName === undefined) throw new Error('save-texture requires textureUuid or textureName')
    if (input.textureUuid !== undefined) assertIdentifier(input.textureUuid, 'texture UUID')
    if (input.textureName !== undefined) assertName(input.textureName, 'texture name')
    return input as unknown as BlockbenchAction
  }

  throw new Error(`Unsupported Blockbench action: ${String((input as { type?: unknown }).type)}`)
}

function assertOnlyKeys(record: Record<string, unknown>, allowed: string[]): void {
  const allowedSet = new Set(allowed)
  if (Object.keys(record).some((key) => !allowedSet.has(key))) {
    throw new Error('Blockbench action contains unsupported fields')
  }
}

function assertName(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 64 || /[\u0000-\u001f/\\]/.test(value)) {
    throw new Error(`Invalid ${label}`)
  }
}

function assertIdentifier(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 64 || !/^[a-zA-Z0-9_-]+$/.test(value)) {
    throw new Error(`Invalid ${label}`)
  }
}

function assertVector(value: unknown, label: string, minimum: number, maximum: number): asserts value is BlockbenchVector3 {
  if (!Array.isArray(value) || value.length !== 3) throw new Error(`${label} must have three coordinates`)
  value.forEach((coordinate) => assertNumber(coordinate, label, minimum, maximum))
}

function assertVector2(value: unknown, label: string, minimum: number, maximum: number): asserts value is [number, number] {
  if (!Array.isArray(value) || value.length !== 2) throw new Error(`${label} must have two coordinates`)
  value.forEach((coordinate) => assertNumber(coordinate, label, minimum, maximum))
}

function assertColor(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string' || !/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(value)) {
    throw new Error(`${label} must be #RRGGBB or #RRGGBBAA`)
  }
}

function validateTextureRectangles(value: unknown, width: number | undefined, height: number | undefined, maximum: number): void {
  if (!Array.isArray(value) || value.length > maximum) throw new Error(`Texture rectangles must contain at most ${maximum} entries`)
  for (const entry of value) {
    if (!isRecord(entry)) throw new Error('Texture rectangle must be an object')
    assertOnlyKeys(entry, ['x', 'y', 'width', 'height', 'color'])
    for (const key of ['x', 'y', 'width', 'height'] as const) {
      if (!Number.isInteger(entry[key]) || typeof entry[key] !== 'number') throw new Error(`Texture rectangle ${key} must be an integer`)
    }
    const x = Number(entry.x)
    const y = Number(entry.y)
    const rectangleWidth = Number(entry.width)
    const rectangleHeight = Number(entry.height)
    if (x < 0 || y < 0 || rectangleWidth < 1 || rectangleHeight < 1) throw new Error('Texture rectangle dimensions are invalid')
    if ((width !== undefined && x + rectangleWidth > width) || (height !== undefined && y + rectangleHeight > height)) {
      throw new Error('Texture rectangle leaves the texture bounds')
    }
    assertColor(entry.color, 'texture rectangle color')
  }
}

function validateMeshVertices(value: unknown): asserts value is Record<string, BlockbenchVector3> {
  if (!isRecord(value)) throw new Error('Mesh vertices must be an object')
  const entries = Object.entries(value)
  if (entries.length < 3 || entries.length > 4096) throw new Error('Mesh requires 3 to 4096 vertices')
  for (const [key, coordinate] of entries) {
    assertIdentifier(key, 'mesh vertex key')
    assertVector(coordinate, `mesh vertex ${key}`, -1024, 1024)
  }
}

function validateMeshFaces(value: unknown, vertices?: unknown): void {
  if (!Array.isArray(value) || value.length < 1 || value.length > 8192) throw new Error('Mesh requires 1 to 8192 faces')
  const vertexKeys = isRecord(vertices) ? new Set(Object.keys(vertices)) : null
  const faceIds = new Set<string>()
  for (const face of value) {
    if (!isRecord(face)) throw new Error('Mesh face must be an object')
    assertOnlyKeys(face, ['id', 'vertices', 'uv', 'textureUuid', 'textureName'])
    if (face.id !== undefined) {
      assertIdentifier(face.id, 'mesh face ID')
      if (faceIds.has(face.id)) throw new Error('Mesh face IDs must be unique')
      faceIds.add(face.id)
    }
    if (!Array.isArray(face.vertices) || face.vertices.length < 3 || face.vertices.length > 64) throw new Error('Mesh face requires 3 to 64 vertices')
    face.vertices.forEach((vertex) => assertIdentifier(vertex, 'mesh face vertex'))
    if (new Set(face.vertices).size !== face.vertices.length) throw new Error('Mesh face contains duplicate vertices')
    if (vertexKeys && face.vertices.some((vertex) => !vertexKeys.has(vertex))) throw new Error('Mesh face references an unknown vertex')
    if (face.uv !== undefined) {
      if (!isRecord(face.uv)) throw new Error('Mesh face UV must be an object')
      for (const [vertex, uv] of Object.entries(face.uv)) {
        if (!face.vertices.includes(vertex)) throw new Error('Mesh face UV references a vertex outside the face')
        assertVector2(uv, 'mesh face UV', -1024, 1024)
      }
    }
    if (face.textureUuid !== undefined) assertIdentifier(face.textureUuid, 'mesh texture UUID')
    if (face.textureName !== undefined) assertName(face.textureName, 'mesh texture name')
  }
}

function validateMeshTopology(vertices: unknown, faces: unknown, requireFaces: boolean): void {
  validateMeshVertices(vertices)
  if (requireFaces || faces !== undefined) validateMeshFaces(faces, vertices)
}

function assertNumber(value: unknown, label: string, minimum: number, maximum: number): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) {
    throw new Error(`${label} is outside the supported range`)
  }
}

function assertTextureSize(value: unknown, label: string): asserts value is number {
  if (!Number.isInteger(value) || typeof value !== 'number' || value < 1 || value > 1024) {
    throw new Error(`${label} must be an integer from 1 to 1024`)
  }
}

function assertOptionalTextureSize(value: unknown): void {
  if (value !== undefined) assertTextureSize(value, 'texture size')
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
