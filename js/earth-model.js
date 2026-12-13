/* Local, orthographic globe. The fragment shader intersects concentric spheres
   so there are no mesh facets at the rim, even at the largest zoom. */
async function createEarthModel() {
  const canvas = document.createElement('canvas');
  canvas.className = 'gl-earth';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.width = canvas.height = 1664;
  const gl = canvas.getContext('webgl2', {
    alpha: true, premultipliedAlpha: false, depth: false, antialias: false,
    // Keep the last pose. A still globe needs no GPU work during hand detection.
    preserveDrawingBuffer: true
  });
  if (!gl) throw new Error('WebGL 2 unavailable');

  const vertex = `#version 300 es
    out vec2 plane;
    void main() {
      // One triangle covers the viewport. The extra 10% holds the atmosphere.
      vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2) * 2.0 - 1.0;
      gl_Position = vec4(p, 0., 1.);
      plane = p * 1.10;
    }`;

  const fragment = `#version 300 es
    precision highp float;
    in vec2 plane;
    out vec4 pixel;
    uniform sampler2D surfaceMap, heightMap, cloudMap, lightMap;
    uniform mat3 tilt;
    const float PI = 3.14159265;
    const vec3 view = vec3(0., 0., 1.);
    const vec3 sun = normalize(vec3(.83, .39, .45));

    // Greenwich is at the centre of all four maps, north is the first row.
    vec2 mapUV(vec3 g) {
      return vec2(.5 + atan(g.x, g.z)/(2.*PI),
                  .5 - asin(clamp(g.y, -1., 1.))/PI);
    }

    vec3 terrainNormal(vec3 g, vec2 uv, float lod) {
      vec2 stepUV = 1. / vec2(textureSize(heightMap, 0));
      vec2 dx = vec2(stepUV.x, 0.);
      vec2 dy = vec2(0., stepUV.y);
      float ew = textureLod(heightMap, uv+dx, lod).r - textureLod(heightMap, uv-dx, lod).r;
      float ns = textureLod(heightMap, uv-dy, lod).r - textureLod(heightMap, uv+dy, lod).r;
      vec3 east = vec3(g.z, 0., -g.x) / max(.001, length(g.xz));
      vec3 north = cross(g, east);
      return transpose(tilt) * normalize(g - 2.65 * (ew*east + ns*north));
    }

    float weatherAt(vec3 g, float lod) {
      vec2 uv = mapUV(g);
      float layer = textureLod(cloudMap, uv, lod).r;
      // The original cloud composite pinches at the poles. Cross-fade to
      // a polar projection there and use fine wisps within the larger banks.
      float polar = smoothstep(.94, .996, abs(g.y));
      vec2 cap = vec2(.76, .32) + g.xz * vec2(.21,.42);
      layer = mix(layer, textureLod(cloudMap, cap, 0.).r, polar);
      vec2 detail = vec2(uv.x * 5., .15 + .70 * abs(2.*fract(uv.y * 3.) - 1.));
      float wisp = textureLod(cloudMap, detail, lod).r;
      return clamp(layer + layer * (.98-layer) * (wisp-.4)*.72*(1.-polar), 0., 1.);
    }

    void main() {
      float r2 = dot(plane, plane);
      float r = sqrt(r2);
      float facingSun = smoothstep(-.45, .86, dot(plane, sun.xy));
      float skyLight = .20 + .80 * facingSun;
      if (r > 1.) {
        float h = r - 1.;
        vec3 air = mix(vec3(.035, .37, 1.), vec3(.70, 1., 1.), exp(-160.*h));
        float haze = .60 * exp(-94.*h) + .40 * exp(-28.*h);
        pixel = vec4(air, haze*skyLight*(1.-smoothstep(.06, .10, h)));
        return;
      }

      float z = sqrt(max(0., 1.-r2));
      vec3 n = vec3(plane, z);
      vec3 g = tilt * n;
      vec2 uv = mapUV(g);
      // Explicit mip levels avoid a derivative discontinuity at the date line.
      float lod = clamp(-log2(max(.025, z*length(g.xz))) - .4, 0., 5.);
      vec3 base = textureLod(surfaceMap, uv, lod).rgb;
      float water = smoothstep(.002, .038, base.b - base.r);
      water = max(water, 1. - smoothstep(.045, .105, max(base.r, base.g)));
      float mu = dot(n, sun);
      float day = smoothstep(-.14, .24, mu);
      float diffuse = sqrt(clamp(.065 + .97*mu, 0., 1.));
      vec3 slope = terrainNormal(g, uv, lod);
      float relief = clamp(dot(slope, sun) - mu, -.34, .4);
      vec3 land = base * vec3(1.18, 1.29, 1.22) + vec3(.037,.084,.077);
      float snow = smoothstep(.57,.86, min(base.b, base.r));
      land = mix(land, base * vec3(.85,.90,.97), snow);
      land *= 1. + .87 * relief;
      float shelf = smoothstep(.03, .55, base.b);
      vec3 sea = vec3(.014,.115,.295) + vec3(.045,.21,.40)*base.b;
      sea += vec3(.014,.211,.115)*shelf;
      vec3 dayColor = mix(land, sea, water) * (.25 + .88*diffuse);

      // A broad, wind-roughened reflection on water, never on mountains.
      float spec = max(0., dot(n, normalize(view + sun)));
      vec3 glint = vec3(1., .99, .94) * (.32*pow(spec, 98.) + .16*pow(spec, 13.));
      dayColor += water * glint;

      // Trace a second, slightly larger sphere and project a separate shadow
      // along the light direction. The clouds stay locked to the chosen pose.
      float cloudRadius = 1.004;
      vec3 top = vec3(plane, sqrt(cloudRadius*cloudRadius-r2))/cloudRadius;
      float cloudLod = max(0., lod - 1.35);
      float density = weatherAt(tilt * top, cloudLod);
      float cover = smoothstep(.08, .99, density);
      float travel = .0035 / max(.29, mu);
      float shadow = weatherAt(tilt * normalize(n + sun * travel), cloudLod+.45);
      dayColor *= 1. - .34 * shadow;
      vec3 cloudColor = mix(vec3(.48,.61,.81), vec3(1.04,1.04,1.03),
                            clamp(1.14*diffuse + .65*(density-shadow), 0., 1.));
      dayColor = mix(dayColor, cloudColor, cover * .92);

      float city = textureLod(lightMap, uv, lod).r;
      float halo = textureLod(lightMap, uv, lod + 2.3).r;
      vec3 lights = vec3(1., .55, .19) * (1.7 * city + .83 * halo)
                  + vec3(.30, .44, .52) * smoothstep(.47,.94,city);
      vec3 night = vec3(.009,.023,.057) + base * vec3(.055,.083,.125);
      night += vec3(.048,.085,.13)*cover + lights*(1.-.55*cover);
      vec3 color = mix(night, dayColor, day);
      color += vec3(.03,.075,.14)*exp(-abs(mu)*7.);
      // Longer paths through the air near the limb scatter more blue light.
      color = mix(color, vec3(.10,.48,1.),
                  (.48 * pow(1.-z, 1.75) + .30 * exp(-z*7.)) * skyLight);
      color += skyLight * vec3(.58,.73,.74) * exp(-z*11.);
      pixel = vec4(color, 1.);
    }`;

  const program = gl.createProgram();
  function attach(type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(shader));
    }
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  attach(gl.VERTEX_SHADER, vertex);
  attach(gl.FRAGMENT_SHADER, fragment);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  const maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  const maps = [
    ['surfaceMap', 'surface.jpg'], ['heightMap', 'height.webp'],
    ['cloudMap', 'cloud.webp'], ['lightMap', 'lights.webp']
  ];
  await Promise.all(maps.map(async ([name, file], unit) => {
    const image = new Image();
    image.src = 'assets/earth/' + file;
    await image.decode();
    let source = image;
    if (image.width > maxSize) {
      source = document.createElement('canvas');
      source.width = maxSize;
      source.height = maxSize / 2;
      source.getContext('2d').drawImage(image, 0, 0, source.width, source.height);
    }
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, unit ? gl.R8 : gl.RGB8, unit ? gl.RED : gl.RGB, gl.UNSIGNED_BYTE, source);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.uniform1i(gl.getUniformLocation(program, name), unit);
    if (gl.getError() !== gl.NO_ERROR) throw new Error('Texture upload failed for ' + file);
  }));
  const rotation = gl.getUniformLocation(program, 'tilt');
  function draw(lon, lat) {
    const c = Math.cos(lat), s = Math.sin(lat);
    const x = Math.cos(lon), y = Math.sin(lon);
    // Rotate into geographic coordinates, including the polar cloud samples.
    gl.uniformMatrix3fv(rotation, false, [x,0,-y, -s*y,c,-s*x, c*y,s,c*x]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  return {canvas, draw};
}
