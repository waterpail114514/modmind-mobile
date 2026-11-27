// Runs inside the isolated, offline Blockbench origin.
(() => {
  const dispatch = /*DESKTOP_DISPATCHER*/ null
  const app = 'https://appassets.androidplatform.net'
  const send = (type, fields = {}) => parent.postMessage({studio: 'blockbench', type, ...fields}, app)
  let activeProject, original, initial
  function captureModelViews() {
    const scene = new THREE.Scene(), models = new THREE.Group()
    const elements = [...Cube.all, ...Mesh.all].filter(element => element.visibility !== false && element.mesh?.geometry)
    for (const element of elements) {
      element.mesh.updateWorldMatrix(true, false)
      const mesh = element.mesh.clone(false)
      mesh.matrix.copy(element.mesh.matrixWorld)
      mesh.matrixAutoUpdate = false
      models.add(mesh)
    }
    scene.add(models, new THREE.AmbientLight(0xffffff, 1.2))
    const light = new THREE.DirectionalLight(0xffffff, 1.8)
    light.position.set(4, 8, 6)
    scene.add(light)
    const bounds = new THREE.Box3().setFromObject(models)
    if (bounds.isEmpty()) throw Error('模型没有可见几何体')
    const center = bounds.getCenter(new THREE.Vector3()), radius = Math.max(.01, bounds.getSize(new THREE.Vector3()).length() * .55)
    const camera = new THREE.OrthographicCamera(-radius, radius, radius, -radius, .001, radius * 10)
    const renderer = new THREE.WebGLRenderer({alpha:true, antialias:true, preserveDrawingBuffer:true})
    try {
      renderer.setSize(160, 160)
      return [['isometric_right',1,.8,1], ['north',0,0,-1], ['east',1,0,0]].map(([view,x,y,z]) => {
        camera.position.set(x,y,z).normalize().multiplyScalar(radius * 3).add(center)
        camera.lookAt(center)
        renderer.render(scene, camera)
        return {view, dataUrl:renderer.domElement.toDataURL('image/png')}
      })
    } finally { renderer.dispose(); renderer.forceContextLoss() }
  }
  function validateMeshes(value) {
    for (const mesh of value.elements || []) {
      if (mesh.type !== 'mesh') continue
      const vertices = mesh.vertices || {}
      for (const [id,point] of Object.entries(vertices)) {
        if (!Array.isArray(point) || point.length!==3 || !point.every(Number.isFinite)) throw Error(mesh.name+' 顶点 '+id+' 的坐标无效')
      }
      for (const [id,face] of Object.entries(mesh.faces || {})) {
        const refs = face.vertices
        if (!Array.isArray(refs) || refs.length<2 || new Set(refs).size!==refs.length || refs.some(key=>!Object.hasOwn(vertices,key)))
          throw Error(mesh.name+' 网格面 '+id+' 的顶点引用无效')
      }
    }
  }
  function serialize() {
    if (!Project || Project !== activeProject) throw Error('请切回打开的项目模型')
    const compiled = Codecs.project.compile({compressed: false, raw: true, bitmaps: true})
    const value = typeof compiled === 'string' ? JSON.parse(compiled) : compiled
    for (const [key, item] of Object.entries(original)) {
      if (key.startsWith('modmind_') && !(key in value)) value[key] = item
    }
    if (activeProject.unhandled_root_fields?.modmind_asset) {
      value.modmind_asset = activeProject.unhandled_root_fields.modmind_asset
    }
    // The codec adds a new creation timestamp on each export.
    if (value.meta && original.meta?.creation_time != null) value.meta.creation_time = original.meta.creation_time
    else if (value.meta) delete value.meta.creation_time
    return JSON.stringify(value)
  }
  window.addEventListener('message', async event => {
    const data = event.data
    if (event.source !== parent || event.origin !== app || data?.studio !== 'blockbench') return
    try {
      if(data.type==='compile-preview' && !activeProject){
        if(!['inspect','intent','refine','advanced','ysm','reference'].includes(data.mode)||!Array.isArray(data.actions)||data.actions.length>500)throw Error('建模程序无效')
        const allowed=new Set(['new-model','add-group','add-cube','create-texture','add-animation','add-keyframe','update-cube','update-group','set-asset-metadata','add-mesh','auto-unwrap-mesh','paint-texture','add-armature','add-bone','set-vertex-weights','add-locator','add-ik-target'])
        if(data.mode==='ysm'){
          if(data.actions.length!==1||data.actions[0]?.type!=='load-source-document'||data.actions[0].document?.format!=='bedrock')throw Error('无效的 YSM 来源')
          allowed.add('load-source-document')
        }
        if(data.actions.some(a=>!allowed.has(a.type)))throw Error('手机编辑器不支持该建模操作')
        if(data.mode==='ysm'){
          original={}
        }else if(data.mode==='intent'||data.mode==='advanced'||data.mode==='reference'){
          if(data.actions[0]?.type!=='new-model')throw Error('建模意图缺少格式')
          original={}
        }else{
          if(data.actions.some(a=>a.type==='new-model'))throw Error('细化操作不能替换模型格式')
          original=JSON.parse(data.content)
          const format=Formats[original.meta?.model_format||'free']
          if(!format)throw Error('当前编辑器缺少此模型格式')
          setupProject(format);Codecs.project.parse(original,data.name)
        }
        for(const action of data.actions)await dispatch(action)
        if(data.mode==='ysm'||data.mode==='reference')await Promise.all(Texture.all.map(texture=>texture.img?.decode?.()))
        activeProject=Project
        if(data.mode==='intent')await dispatch({type:'set-asset-metadata',metadata:{source:'GENERATED',intentHash:data.intentHash}})
        validateMeshes({elements:Mesh.all})
        const content=data.mode==='inspect'?data.content:serialize()
        if(new TextEncoder().encode(content).length>256*1024)throw Error('候选模型超过 256 KiB')
        Canvas.updateAll()
        await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))
        let nativeExport
        if(data.mode==='inspect'&&Project.format.id==='bedrock'){
          const {content:geometry}=await dispatch({type:'serialize-export'})
          nativeExport={geometry}
          if(Animation.all.length)nativeExport.animations=JSON.stringify(AnimationCodec.codecs.bedrock.compileFile(Animation.all))
        }
        send('candidate',{content,views:captureModelViews(),nativeExport})
      } else if (data.type === 'open' && !activeProject) {
        original = JSON.parse(data.content)
        const format = Formats[original.meta?.model_format || 'free']
        if (!format) throw Error('当前编辑器缺少此模型格式')
        setupProject(format)
        Codecs.project.parse(original, data.name)
        activeProject = Project
        initial = serialize()
        for (const name of ['finish_edit', 'undo', 'redo']) Blockbench.on(name, () => send('edited'))
        send('opened')
      } else if (data.type === 'pause-animation' && activeProject) {
        if(typeof Timeline !== 'undefined' && Timeline.playing) Timeline.pause()
      } else if (data.type === 'snapshot' && activeProject) {
        validateMeshes({elements:Mesh.all})
        const content = serialize()
        if (new TextEncoder().encode(content).length > 256 * 1024) throw Error('模型超过 256 KiB，请缩小贴图或减少部件后再保存')
        send('snapshot', {id: data.id, content, changed: content !== initial})
      } else if (data.type === 'saved' && activeProject) {
        initial = data.content
      }
    } catch (error) { send('error', {id: data.id, message: String(error.message || error).slice(0, 240)}) }
  })
  window.addEventListener('load', () => {
    if (window.Blockbench?.setup_successful) send('ready')
    else send('error', {message: 'Blockbench 启动失败，请检查系统 WebView 与图形支持'})
  })
})()
