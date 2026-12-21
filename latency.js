'use strict'

const endpoint = 'https://90x6smwna9.execute-api.us-east-1.amazonaws.com/prod/'
const phases = ['wait','dns','tcp','tfb','download']
const labels = { wait:'Wait', dns:'DNS', tcp:'TCP', tfb:'TTFB', download:'Download', total:'Total' }
const colors = ['#8796ae','#7362df','#149cb7','#2064ed','#d99024']
const metrics = {1:'dns',2:'tcp',3:'wait',4:'tfb',6:'total'}

// Rounded snapshot of the public site's response. Never substituted for a failed test.
// Probe longitude, latitude, display name, destination, IP, timings and destination coordinates.
const snapshot = [
  [-95.8608,41.2619,'Iowa','Chicago','13.249.141.11',2,95,11,112,0,220,-87.63,41.88],
  [3.8184,50.4491,'Belgium','Paris','13.249.228.86',2,97,9,97,1,205,2.35,48.86],
  [-80.0131,33.196,'S. Carolina','Atlanta','99.84.237.86',2,96,12,101,0,211,-84.39,33.75],
  [-77.48749,39.04372,'Virginia','Washington','3.170.19.71',197,1,39,120,2,360,-77.04,38.91],
  [-73.58781,45.50884,'Montreal','Montreal','3.162.3.79',102,57,40,86,14,300,-73.57,45.5],
  [-121.89496,37.33939,'California','San Jose','13.249.74.43',140,40,20,100,2,303,-121.89,37.34],
  [139.6917,35.6895,'Tokyo','Chiyoda City','3.165.11.83',2,94,10,101,89,295,139.75,35.69],
  [-6.24889,53.33306,'Ireland','Dublin','18.65.194.28',161,1,38,81,58,340,-6.26,53.35],
  [151.20732,-33.86785,'Sydney','Sydney','3.175.115.46',161,1,38,101,1,302,151.21,-33.87],
  [72.88261,19.07283,'Mumbai','Mumbai','108.158.61.42',121,57,61,100,2,341,72.83,18.96]
]

function target(input) {
  const raw = input.trim()
  const url = new URL(/^https?:\/\//i.test(raw) ? raw : 'https://' + raw)
  if (!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/.test(url.hostname)
      || url.username || url.password || url.port || /[?#\\]/.test(raw)
      || url.pathname.includes('__') || raw.length > 1024) {
    throw new Error('Use a public domain and optional path without credentials, ports, query strings, fragments or double underscores.')
  }
  const path = url.pathname === '/' ? '' : url.pathname
  return {
    name: url.origin + path,
    key: (url.protocol === 'https:' ? '1' : '0') + url.hostname + path.replaceAll('/', '__')
  }
}

function coord(x,y) {
  return Number.isFinite(x) && Number.isFinite(y) && Math.abs(x)<=180 && Math.abs(y)<=90
}
function normalize(response) {
  if (!Array.isArray(response)) throw new Error('Unexpected response from ServerLatency.')
  const rows = new Map()
  for (const item of response) {
    // The legacy API swaps these two fields only on the probe.
    const x = item?.lamb?.lat, y = item?.lamb?.long
    if (!coord(x,y) || !item.time) continue
    const time = {}
    for (const key of Object.keys(labels)) {
      const v = item.time[key]
      time[key] = Number.isFinite(v) && v >= 0 ? v : null
    }
    if (time.total == null && time.tfb == null) continue
    const id = x.toFixed(4) + ',' + y.toFixed(4)
    const place = snapshot.find(([lon,lat])=>Math.abs(x-lon)<.05 && Math.abs(y-lat)<.05)
    const dest = item.serv
    rows.set(id, {id,x,y,time, name:place?.[2] || String(item.region || id),
      city:String(item.city || 'Unknown'), ip:String(item.serverIp || '—'),
      strokeColor: /^(?:[a-z]{3,20}|#[a-f0-9]{6})$/i.test(item.strokeColor || '') ? item.strokeColor : 'green',
      org:String(item.org || 'Unknown network'),
      dest:coord(dest?.long,dest?.lat) ? dest : null})
  }
  if (!rows.size) throw new Error('No usable measurements returned. Check the URL and retry.')
  return {rows, omitted:response.length-rows.size}
}

async function request(site) {
  const controller = new AbortController()
  const timer = setTimeout(()=>controller.abort(),45000)
  try {
    const reply = await fetch(endpoint + site.key,{signal:controller.signal,cache:'no-store',referrerPolicy:'no-referrer'})
    if (!reply.ok) throw new Error('ServerLatency returned HTTP ' + reply.status)
    return normalize(await reply.json())
  } catch (err) {
    if (controller.signal.aborted) throw new Error('Test timed out after 45 seconds.')
    if (err instanceof TypeError) throw new Error('Cannot reach API. Check your connection or allowed origin.')
    if (err instanceof SyntaxError) throw new Error('Invalid JSON response.')
    throw err
  } finally { clearTimeout(timer) }
}

function median(values) {
  const v = values.filter(Number.isFinite).sort((a,b)=>a-b)
  return v.length ? (v[Math.floor(v.length/2)] + v[Math.floor((v.length-1)/2)]) / 2 : null
}
function escapeText(s) {
  return String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
}
function csvCell(s) {
  const safe = /^\s*[=+@-]/.test(String(s)) ? "'" + s : String(s ?? '')
  return '"' + safe.replaceAll('"','""') + '"'
}
const ms = n => n == null ? '—' : Math.round(n) + ' ms'
const $ = s => document.querySelector(s)
let reports = [], active = 0, metric = 'tfb', selected, order = 'tfb', direction = 1
const limits = () => ['tfb','total'].includes(metric) ? [200,400] : [30,70]
const color = n => n == null ? '#8392a6' : ['#079a77','#e39313','#e15158'][limits().filter(x=>n>=x).length]
const siteLabel = i => reports.length>1 ? (i ? 'B · ' : 'A · ') : ''

// Google Maps handles projection and navigation. Keep the static map for offline use.
let mapUI
function loadGoogleMap() {
  const fallback = ()=>{
    mapUI = null
    $('#google-map').hidden = $('#map-tools').hidden = true
    $('#map').hidden = false
  }
  window.gm_authFailure = fallback
  window.showProbeMap = ()=>{
    if (!window.google?.maps?.OverlayView) return fallback()
    try {
      $('#google-map').hidden = $('#map-tools').hidden = false
      $('#map').hidden = true
      mapUI = createProbeMap(window.google.maps)
      if (reports.length) display()
    } catch (error) {
      fallback()
      console.warn('Interactive map unavailable',error.message)
    }
  }
  const script = document.createElement('script')
  script.async = true
  script.onerror = fallback
  script.src = 'https://maps.googleapis.com/maps/api/js?key=AIzaSyB8LykWBK3Szo9MB9xpomRaom73FDr0K4M&libraries=marker&loading=async&callback=showProbeMap'
  document.head.append(script)
}

function chooseProbe(id,index,showPopup=true) {
  active = index
  selected = id
  display()
  if (showPopup) mapUI?.open()
}
function createProbeMap(g) {
  const root = $('#google-map')
  const map = new g.Map(root,{center:{lat:17,lng:10},zoom:2})
  const popup = new g.InfoWindow({maxWidth:305,ariaLabel:'Location timings'})
  const layer = $('#layer')
  const probe = row=>({lat:row.y,lng:row.x})
  const edge = row=>row.dest && ({lat:row.dest.lat,lng:row.dest.long})
  let overlays = [], points = [], previous, lastMode, anchor
  const overlay = new g.OverlayView()
  const holder = document.createElement('div')
  holder.style.position = 'absolute'
  overlay.onAdd = ()=>overlay.getPanes().overlayMouseTarget.append(holder)
  overlay.onRemove = ()=>holder.remove()
  // Place labels away from collisions and draw short leaders back to exact coordinates.
  overlay.draw = ()=>{
    const projection = overlay.getProjection()
    if (layer.value==='original' || !projection || !points.length) return
    const occupied = []
    const width = root.clientWidth
    for (const {position,button,leader,chosen} of points) {
      const loc = new g.LatLng(position)
      const p = projection.fromLatLngToDivPixel(loc)
      const screen = projection.fromLatLngToContainerPixel(loc)
      const compact = width<480 && !chosen && map.getZoom()<3
      button.classList.toggle('compact',compact)
      const w = button.offsetWidth || 58, h = button.offsetHeight || 26
      let dy = 0
      for (const shift of [0,-1,1,-2,2,-3,3,-4,4]) {
        dy = shift*(h+4)
        if (screen.y+dy<h/2 || screen.y+dy>root.clientHeight-h/2) continue
        if (!occupied.some(o=>Math.abs(o.x-p.x)<(w+o.w)/2+3 && Math.abs(o.y-p.y-dy)<(h+o.h)/2+3)) break
      }
      if (screen.y<0 || screen.y>root.clientHeight) dy=0
      occupied.push({x:p.x,y:p.y+dy,w,h})
      button.style.left = p.x+'px'
      button.style.top = p.y+dy+'px'
      leader.style.cssText = 'position:absolute;pointer-events:none;background:#526783;width:1px;left:'+p.x+'px;top:'+(p.y+Math.min(0,dy))+'px;height:'+Math.abs(dy)+'px'
    }
  }
  overlay.setMap(map)
  function fit() {
    if (!points.length) return
    const bounds = new g.LatLngBounds()
    points.forEach(p=>bounds.extend(p.position))
    for (const row of reports[active].rows.values()) {
      bounds.extend(probe(row))
      if (row.dest) bounds.extend(edge(row))
    }
    const span = bounds.toSpan()
    if (span.lng()>230 && root.clientWidth>0) {
      // Fit a single world across a wide panel, leaving space for the labels.
      const zoom = Math.log2(root.clientWidth/256)
      map.moveCamera({center:bounds.getCenter(),zoom:Math.max(0,zoom)})
    } else map.fitBounds(bounds,35)
  }
  function open() {
    if (!anchor) return
    const r = reports[active].rows.get(selected)
    const lines = [...phases,'total'].map(k=>'<div><span>'+labels[k]+'</span><b>'+ms(r.time[k])+'</b></div>').join('')
    popup.setContent('<div class="map-info"><h3>'+escapeText(r.name)+' → '+escapeText(r.city)+'</h3><p>'+
      escapeText(r.ip)+'<br>'+escapeText(r.org)+'</p>'+lines+'</div>')
    popup.setPosition(anchor)
    popup.open({map,shouldFocus:false})
  }
  function render(rows) {
    const compare = reports.length===2
    layer.querySelector('[value="compare"]').disabled = !compare
    if (!compare && layer.value==='compare') layer.value='latency'
    const mode = layer.value
    root.classList.toggle('original-map',mode==='original')
    $('#map-note').textContent = {latency:'Select a probe for timings',routes:'Blue rings mark destinations',edges:'Estimated edge locations',compare:'Site A / Site B · ms'}[mode]
    popup.close()
    overlays.forEach(o=>o.setMap(null))
    overlays = []
    holder.replaceChildren()
    points = []
    if (mode==='original') {
      $('.geo .key').innerHTML = '<span style="--c:red">Probe</span><span style="--c:#e6bf00">Destination</span>'
      $('#map-note').textContent = 'Larger circles indicate higher TTFB'
      // Preserve the original framing and the 10 km per millisecond visual scale.
      const report = reports[active]
      if (previous!==report || lastMode!==mode) {
        const first = report.rows.values().next().value
        map.setCenter({lat:first.y,lng:first.x+25})
        map.setZoom(2)
      }
      previous=report
      lastMode=mode
      for (const r of report.rows.values()) {
        const position = probe(r)
        points.push({position})
        if (r.id===selected) anchor = position
        const marker = (point,strokeColor,title,zIndex)=>{
          const m = new g.Marker({map,position:point,title,zIndex,
            icon:{path:g.SymbolPath.CIRCLE,strokeColor,scale:3}})
          m.addListener('click',()=>chooseProbe(r.id,active))
          overlays.push(m)
        }
        marker(position,'red',r.name+' · '+ms(r.time.tfb),2)
        if (r.time.tfb!=null) overlays.push(new g.Circle({
          map,center:position,radius:r.time.tfb*10000,clickable:false,
          strokeColor:'#FF0000',strokeOpacity:.2,strokeWeight:1,
          fillColor:'#FF0000',fillOpacity:.05
        }))
        if (!r.dest) continue
        marker(edge(r),'yellow',r.city+' · '+r.ip,1)
        overlays.push(new g.Polyline({map,path:[position,edge(r)],clickable:false,
          strokeColor:r.strokeColor,strokeOpacity:1,strokeWeight:2}))
      }
      return
    }
    const show = mode==='compare' ? [...rows,...reports[1-active].rows.values()].filter((r,i,list)=>list.findIndex(s=>s.id===r.id)===i) : [...rows]
    show.sort((a,b)=>Number(b.id===selected)-Number(a.id===selected))
    for (const r of show) {
      const chosen = r.id===selected
      const position = mode==='edges' && r.dest ? edge(r) : probe(r)
      if (chosen) anchor = position
      if (r.dest && (mode==='routes'||(chosen && mode==='latency'))) {
        overlays.push(new g.Polyline({map,path:[probe(r),edge(r)],geodesic:true,strokeColor:'#185bee',strokeWeight:chosen?3:2,strokeOpacity:chosen?1:.62,clickable:false,
          icons:[{icon:{path:g.SymbolPath.CIRCLE,scale:10,strokeColor:'#185bee',strokeWeight:2,fillOpacity:0},offset:'100%'}]}))
      }
      const button = document.createElement('button')
      const leader = document.createElement('span')
      const value = r.time[metric]
      button.className = 'probe-label'
      button.style.setProperty('--c',color(value))
      button.setAttribute('aria-pressed',String(chosen))
      button.textContent = mode==='compare' ? reports.map(s=>{
        const n = s.rows.get(r.id)?.time[metric]
        return n==null?'—':Math.round(n)
      }).join(' / ') : mode==='edges' ? (r.dest?r.city:'Unknown') : ms(value)
      button.title = r.name+' → '+r.city+' · '+labels[metric]+' '+ms(value)
      button.setAttribute('aria-label',button.title)
      button.onclick = ()=>chooseProbe(r.id,reports[active].rows.has(r.id)?active:1-active)
      g.OverlayView.preventMapHitsAndGesturesFrom(button)
      holder.prepend(leader)
      holder.append(button)
      points.push({position,button,leader,chosen})
    }
    overlay.draw()
    if (previous!==reports || lastMode!==mode) fit()
    previous=reports
    lastMode=mode
  }
  const resize = new ResizeObserver(()=>{
    if (layer.value!=='original' && root.clientWidth && reports.length && !$('#results').hidden) fit()
  })
  resize.observe(root)
  $('#fit').onclick = ()=>{popup.close();fit()}
  layer.onchange = ()=>display()
  map.addListener('click',()=>popup.close())
  return {render,open}
}

function display() {
  $('#results').hidden = !reports.length
  if (!reports.length) return
  $('#domains').textContent = reports.map((r,i)=>siteLabel(i)+r.name).join('   /   ')
  $('#view').hidden = reports.length < 2
  $('#view').value = active
  const [low, high] = limits()
  const summaries = reports.map(({rows})=>{
    const list = [...rows.values()].filter(r=>r.time[metric]!=null).sort((a,b)=>a.time[metric]-b.time[metric])
    return [ms(median(list.map(r=>r.time[metric]))),ms(list[0]?.time[metric]),ms(list.at(-1)?.time[metric]),
      list.filter(r=>r.time[metric]<low).length+' / '+list.length,
      [list.length+' locations',list[0]?.name,list.at(-1)?.name,'Locations']]
  })
  $('#stats').innerHTML = ['Median '+labels[metric],'Fastest','Slowest','Under '+low+' ms'].map((t,i)=>
    '<article><small>'+t+'</small><b>'+siteLabel(0)+summaries[0][i]+'</b><small>'+
    (summaries[1]?'B · '+summaries[1][i]:escapeText(summaries[0][4][i] || '—'))+'</small></article>').join('')
  $('#network').textContent = reports.map((r,i)=>siteLabel(i)+[...new Set([...r.rows.values()].map(row=>row.org))].join(', ')).join('   /   ')
  $('.key').innerHTML = ['< '+low,low+'–'+(high-1),high+'+ ms'].map((t,i)=>
    '<span style="--c:'+color([0,low,high][i])+'">'+t+'</span>').join('')
  const rows = [...reports[active].rows.values()].sort((a,b)=>(a.time[metric]??Infinity)-(b.time[metric]??Infinity))
  if (!reports[active].rows.has(selected)) selected = rows[0].id
  const max = Math.max(1,...rows.map(r=>r.time[metric]))
  $('#rank').innerHTML = rows.map(r=>'<button class="row" data-id="'+r.id+'" style="--c:'+color(r.time[metric])+
    ';--size:'+100*r.time[metric]/max+'%"><span>'+escapeText(r.name)+'</span><u></u><em>'+ms(r.time[metric])+'</em></button>').join('')
  document.querySelectorAll('.dot,.routes').forEach(el=>el.remove())
  const r = reports[active].rows.get(selected)
  const point = (x,y)=>[360+2*x,168-2*y]
  const [x,y] = point(r.x,r.y)
  if (r.dest) {
    const [tx,ty] = point(r.dest.long,r.dest.lat)
    $('#map').insertAdjacentHTML('beforeend','<svg class="routes" aria-hidden="true" viewBox="0 0 720 322"><line x1="'+x+'" y1="'+y+'" x2="'+tx+'" y2="'+ty+'" stroke="#185bee" stroke-width="2"/><circle cx="'+tx+'" cy="'+ty+'" r="10" stroke="#185bee" stroke-width="2" fill="none"/></svg>')
  }
  for (const row of rows) {
    const pin = document.createElement('button')
    pin.className = 'dot'
    pin.dataset.id = row.id
    if (row.x>100) pin.dataset.east = ''
    if (row.x< -100) pin.dataset.west = ''
    pin.dataset.tip = row.name+' · '+ms(row.time[metric])
    pin.setAttribute('aria-label',pin.dataset.tip)
    pin.style.cssText = 'left:'+(row.x+180)/3.6+'%;top:'+(84-row.y)/1.61+'%;--c:'+color(row.time[metric])
    $('#map').append(pin)
  }
  $('#hint').textContent = r.name+' → '+r.city+' · '+r.ip+' · '+labels[metric]+' '+ms(r.time[metric])
  document.querySelectorAll('[data-id]').forEach(el=>{
    el.classList.toggle(el.classList.contains('dot')?'active':'selected',el.dataset.id===selected)
    el.setAttribute('aria-pressed',String(el.dataset.id===selected))
    el.onclick = ()=>{
      selected = el.dataset.id
      const cls = el.classList.contains('dot')?'.dot':'.row'
      display()
      mapUI?.open()
      $(cls+'[data-id="'+selected+'"]').focus({preventScroll:true})
    }
  })
  table()
  mapUI?.render(rows)
}

function table() {
  const ids = [...new Set(reports.flatMap(r=>[...r.rows.keys()]))]
  const get = id => reports[active].rows.get(id)
  ids.sort((a,b)=>{
    if (!get(a) || !get(b)) return Number(!!get(b))-Number(!!get(a))
    if (order==='name') return direction*get(a).name.localeCompare(get(b).name)
    const v = get(a).time[order], w = get(b).time[order]
    return v==null || w==null ? Number(v==null)-Number(w==null) : direction*(v-w)
  })
  const columns = ['name','destination',...phases,'total','bar']
  const titles = {...labels,name:'Probe',destination:'Destination',bar:'Timing (ms)'}
  const head = columns.map(k=>'<th scope="col">'+(['destination','bar'].includes(k)?titles[k]:
    '<button data-sort="'+k+'">'+titles[k]+(order===k?(direction===1?' ↑':' ↓'):' ↕')+'</button>')+'</th>').join('')
  const max = Math.max(1,...reports.flatMap(r=>[...r.rows.values()].map(row=>Math.max(row.time.total,phases.reduce((s,k)=>s+row.time[k],0)))))
  const body = ids.map(id=>reports.map(({rows},i)=>{
    const row = rows.get(id)
    if (!row) return '<tr><td>'+siteLabel(i)+escapeText(reports[1-i].rows.get(id).name)+'</td><td colspan="8">No measurement</td></tr>'
    const t = row.time
    const bars = phases.map((k,j)=>'<span title="'+labels[k]+' '+ms(t[k])+'" style="--c:'+colors[j]+';--w:'+100*t[k]/max+'%"></span>').join('')
    return '<tr class="'+(row.id===selected && i===active?'chosen':'')+'"><td><button class="probe-link" data-probe="'+row.id+'" data-site="'+i+'">'+siteLabel(i)+escapeText(row.name)+'</button></td><td>'+escapeText(row.city)+'<br><small>'+escapeText(row.ip)+'</small></td>'+
      [...phases,'total'].map(k=>'<td>'+(k===metric?'<i style="--c:'+color(t[k])+'"></i>':'')+
        (t[k]==null?'—':Math.round(t[k]))+'</td>').join('')+'<td><div class="bar">'+bars+'</div></td></tr>'
  }).join('')).join('')
  $('#timings').innerHTML = '<thead><tr>'+head+'</tr></thead><tbody>'+body+'</tbody>'
  document.querySelectorAll('[data-probe]').forEach(btn=>btn.onclick=()=>{
    chooseProbe(btn.dataset.probe,Number(btn.dataset.site))
    $(mapUI?'#google-map':'#map').scrollIntoView({block:'center'})
  })
  document.querySelectorAll('[data-sort]').forEach(btn=>btn.onclick=()=>{
    direction = order===btn.dataset.sort ? -direction : 1
    order = btn.dataset.sort
    table()
    $('[data-sort="'+order+'"]').focus({preventScroll:true})
  })
}
function csv() {
  const lines = [['Source','URL','Probe','Destination','Server IP','Network',...Object.values(labels).map(t=>t+' (ms)')]]
  for (const report of reports) {
    for (const r of report.rows.values()) {
      lines.push([report.source,report.name,r.name,r.city,r.ip,r.org,...Object.keys(labels).map(k=>r.time[k])])
    }
  }
  return lines.map(row=>row.map(csvCell).join(',')).join('\r\n')
}
function openGuide() {
  const report = reports[active]
  const current = !$('#results').hidden && report?.rows.get(selected)
  const row = current || normalize([{
    lamb:{lat:-73.58781,long:45.50884},city:'Montreal',
    time:{wait:102,dns:57,tcp:40,tfb:86,download:14,total:300}
  }]).rows.values().next().value
  const descriptions = ['Initial request wait','Look up the IP address','Open the connection',
    'Wait for the first byte','Receive the response body']
  $('#guide-source').textContent = current && report.source==='live' ? siteLabel(active)+'Selected result' : 'Saved example'
  $('#guide-route').textContent = row.name+' → '+row.city
  $('#guide-total').textContent = ms(row.time.total)
  $('#guide-times').innerHTML = phases.map((key,i)=>
    '<div><dt style="--c:'+colors[i]+'"><b>'+labels[key]+'</b><span>'+descriptions[i]+
    '</span></dt><dd>'+ms(row.time[key])+'</dd></div>').join('')
  const present = phases.filter(k=>row.time[k]>0)
  $('#guide-strip').hidden = !present.length
  $('#guide-strip').innerHTML = present.map(k=>
    '<span style="--c:'+colors[phases.indexOf(k)]+';flex:'+row.time[k]+'"></span>').join('')
  const peak = present.sort((a,b)=>row.time[b]-row.time[a])[0]
  $('#guide-insight').textContent = (peak ? labels[peak]+' was the longest reported phase at '+ms(row.time[peak])+'. ' : '')+
    'Here, TTFB excludes wait, DNS and TCP. Rounded phases may differ from the total.'
  const guide = $('#guide')
  guide.querySelectorAll('details').forEach(el=>el.open=false)
  guide.showModal()
  guide.scrollTop = 0
}
function init() {
  $('#guide-open').onclick = openGuide
  const [a,b] = document.querySelectorAll('input')
  const status = $('#status')
  $('.legend').innerHTML = phases.map((k,i)=>'<span style="--c:'+colors[i]+'">'+labels[k]+'</span>').join('')
  $('#compare').onclick = ()=>{
    b.hidden = !b.hidden
    b.required = !b.hidden
    $('#compare').textContent = b.hidden?'＋ Compare':'− Remove'
    if (!b.hidden) b.focus()
    else if (reports.length>1) { reports = reports.slice(0,1); active = 0; display() }
  }
  $('#metric').onchange = e=>{
    order = metric = metrics[e.target.value]
    direction = 1
    selected = null
    display()
  }
  $('#view').onchange = e=>{active = +e.target.value;display()}
  $('#csv').onclick = ()=>{
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([csv()],{type:'text/csv;charset=utf-8'}))
    a.download = 'serverlatency-'+reports[0].source+'.csv'
    a.click()
    setTimeout(()=>URL.revokeObjectURL(a.href),2000)
  }
  $('form').onsubmit = async e=>{
    e.preventDefault()
    let sites
    try {
      sites = (b.hidden?[a]:[a,b]).map(el=>target(el.value))
      if (sites[0].key===sites[1]?.key) throw new Error('Choose two different URLs.')
    } catch (err) {
      status.className = 'error'
      status.textContent = err instanceof TypeError?'Enter a valid public website URL.':err.message
      $('#results').hidden = true
      return
    }
    const controls = document.querySelectorAll('form input,form button')
    controls.forEach(c=>c.disabled=true)
    status.className = ''
    reports = []
    active = 0
    selected = null
    display()
    const completed = new Map(), errors = []
    const start = Date.now()
    const progress = ()=>{status.textContent = 'Testing · '+completed.size+' of '+sites.length+' received · '+Math.floor((Date.now()-start)/1000)+' s'}
    progress()
    const timer = setInterval(progress,1000)
    try {
      await Promise.all(sites.map(async site=>{
        try {
          const result = await request(site)
          completed.set(site.key,{...result,name:site.name,source:'live'})
          if (result.omitted) errors.push(site.name+' · '+result.omitted+' incomplete or duplicate records omitted.')
        } catch (err) { errors.push(site.name+' · '+err.message) }
        reports = sites.map(s=>completed.get(s.key)).filter(Boolean)
        progress()
        display()
      }))
      status.className = errors.length ? 'error' : ''
      status.textContent = [reports.length?'Live report · '+new Date().toLocaleString():'Test failed',...errors].join(' · ')
    } finally {
      clearInterval(timer)
      controls.forEach(c=>c.disabled=false)
    }
  }
  const example = snapshot.map(([x,y,name,city,serverIp,wait,dns,tcp,tfb,download,total,long,lat])=>({
    lamb:{lat:x,long:y},serv:{long,lat},region:name,city,serverIp,org:'AWS CloudFront (GLOBAL)',time:{wait,dns,tcp,tfb,download,total}
  }))
  reports = [{name:'https://www.serverlatency.com',source:'snapshot',...normalize(example)}]
  status.textContent = 'Example report · Saved measurements from 10 locations. Run a test to refresh.'
  display()
}
if (typeof document !== 'undefined') {
  init()
  loadGoogleMap()
}
if (typeof module !== 'undefined') module.exports = {target,normalize,request,median,csvCell,escapeText}
