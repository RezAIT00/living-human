/** The shading language without its generic types: @types/three cannot follow node graphs of this size. Runtime objects are the originals. */
import * as TSL from 'three/tsl';
const T = TSL as any;
export const {
  Fn, If, LTC_Evaluate, LTC_Uv, Loop, abs, asin, atan, attribute, bool, cameraPosition, cameraProjectionMatrix, cameraProjectionMatrixInverse, cameraViewMatrix, clamp, cos, cross, dFdx, dFdy, diffuseColor, diffuseContribution, dot, exp, faceDirection, float, floor, fract, fwidth, varyingProperty, vertexIndex, getViewPosition, hash, int, ivec2, length, log2, mat3, max, min, mix, modelWorldMatrix, modelWorldMatrixInverse, mrt, mx_noise_float, normalGeometry, normalLocal, normalView, normalViewGeometry, normalize, output, positionGeometry, positionLocal, positionPrevious, positionView, positionViewDirection, positionWorld, pow, property, refract, renderOutput, roughness, screenCoordinate, screenSize, screenUV, select, sign, sin, smoothstep, specularColor, specularF90, sqrt, texture, transformNormalToView, uniform, uniformArray, uv, varying, vec2, vec3, vec4, velocity,
} = T;
