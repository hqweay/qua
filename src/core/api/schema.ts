/**
 * **机器接口的结构校验与引用收集**：都从契约的 input JSON Schema 推出，不逐命令手写。
 *
 * 支持契约实际用到的 JSON Schema 子集：type / required / properties / additionalProperties /
 * items / oneOf / enum / minLength / maxLength / minimum / maximum / minItems / maxItems / pattern。
 * 领域语义（值是否合 kind、别名冲突、查询 spec 合法性等）仍归 handler。
 */

interface RefBucket {
  names: string[]
  ids: string[]
  dates: string[]
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

function err(path: string, message: string): string {
  return `${path}: ${message}`
}

function validateNode(schema: Record<string, unknown>, value: unknown, path: string): string | null {
  const schemaType = schema.type
  if (schemaType === 'object') {
    if (!isRecord(value)) return err(path, 'must be an object')
  } else if (schemaType === 'array') {
    if (!Array.isArray(value)) return err(path, 'must be an array')
  } else if (schemaType === 'string') {
    if (typeof value !== 'string') return err(path, 'must be a string')
  } else if (schemaType === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return err(path, 'must be a number')
  } else if (schemaType === 'integer') {
    if (typeof value !== 'number' || !Number.isInteger(value)) return err(path, 'must be an integer')
  } else if (schemaType === 'boolean') {
    if (typeof value !== 'boolean') return err(path, 'must be a boolean')
  }

  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    return err(path, `must be one of ${schema.enum.map((x) => JSON.stringify(x)).join(', ')}`)
  }

  if (typeof value === 'string') {
    const minLength = schema.minLength
    if (typeof minLength === 'number' && value.length < minLength) {
      return err(path, `must have at least ${minLength} character(s)`)
    }
    const maxLength = schema.maxLength
    if (typeof maxLength === 'number' && value.length > maxLength) {
      return err(path, `must have at most ${maxLength} character(s)`)
    }
    const pattern = schema.pattern
    if (typeof pattern === 'string') {
      try {
        if (!new RegExp(pattern).test(value)) return err(path, `must match ${pattern}`)
      } catch {
        return err(path, `invalid pattern ${pattern}`)
      }
    }
  }

  if (typeof value === 'number') {
    const minimum = schema.minimum
    if (typeof minimum === 'number' && value < minimum) return err(path, `must be >= ${minimum}`)
    const maximum = schema.maximum
    if (typeof maximum === 'number' && value > maximum) return err(path, `must be <= ${maximum}`)
  }

  if (Array.isArray(value)) {
    const minItems = schema.minItems
    if (typeof minItems === 'number' && value.length < minItems) {
      return err(path, `must have at least ${minItems} item(s)`)
    }
    const maxItems = schema.maxItems
    if (typeof maxItems === 'number' && value.length > maxItems) {
      return err(path, `must have at most ${maxItems} item(s)`)
    }
    const items = schema.items
    if (isRecord(items)) {
      for (let i = 0; i < value.length; i += 1) {
        const e = validateNode(items, value[i], `${path}[${i}]`)
        if (e) return e
      }
    }
  }

  if (isRecord(value)) {
    const required = Array.isArray(schema.required)
      ? schema.required.filter((k): k is string => typeof k === 'string')
      : []
    for (const key of required) {
      if (!(key in value) || value[key] === undefined) return err(path, `missing required argument ${key}`)
    }
    const props = isRecord(schema.properties) ? schema.properties : undefined
    if (props) {
      for (const [key, propSchema] of Object.entries(props)) {
        if (!(key in value) || value[key] === undefined) continue
        if (!isRecord(propSchema)) continue
        const e = validateNode(propSchema, value[key], `${path}.${key}`)
        if (e) return e
      }
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (value[key] === undefined) continue
        if (!props || !(key in props)) return err(path, `unknown argument ${key}`)
      }
    }
  } else if (Array.isArray(schema.required) && schema.required.length > 0) {
    return err(path, 'must be an object')
  }

  if (Array.isArray(schema.oneOf)) {
    let matched = 0
    for (const branch of schema.oneOf) {
      if (isRecord(branch) && validateNode(branch, value, path) === null) matched += 1
    }
    if (matched !== 1) return err(path, 'must match exactly one allowed shape')
  }
  return null
}

/** 按契约 input schema 校验一次机器调用参数；通过回 null，失败回可读原因。 */
export function validateApiArgs(schema: Record<string, unknown>, value: unknown): string | null {
  return validateNode(schema, value, 'args')
}

function addValue(bucket: RefBucket, key: 'names' | 'ids' | 'dates', v: unknown): void {
  if (typeof v === 'string' && v !== '') bucket[key].push(v)
}

function collectPropsBag(v: unknown, bucket: RefBucket): void {
  if (Array.isArray(v)) {
    for (const item of v) collectPropsBag(item, bucket)
    return
  }
  if (!isRecord(v)) return
  addValue(bucket, 'ids', v.id)
  addValue(bucket, 'names', v.alias)
  addValue(bucket, 'names', v.name)
  addValue(bucket, 'dates', v.date)
  for (const item of Object.values(v)) collectPropsBag(item, bucket)
}

function collectByMarker(marker: string, value: unknown, bucket: RefBucket): void {
  if (marker === 'block-ref') {
    if (!isRecord(value)) return
    addValue(bucket, 'ids', value.id)
    addValue(bucket, 'names', value.alias)
    addValue(bucket, 'dates', value.date)
    return
  }
  if (marker === 'name-ref') {
    if (typeof value === 'string') {
      addValue(bucket, 'names', value)
      return
    }
    if (!isRecord(value)) return
    addValue(bucket, 'ids', value.id)
    addValue(bucket, 'names', value.name)
    return
  }
  if (marker === 'name') {
    addValue(bucket, 'names', value)
    return
  }
  if (marker === 'date') {
    addValue(bucket, 'dates', value)
    return
  }
  if (marker === 'props-bag') {
    collectPropsBag(value, bucket)
    return
  }
  if (marker === 'block-id') {
    addValue(bucket, 'ids', value)
    return
  }
  if (marker === 'prop-or-id') {
    addValue(bucket, 'ids', value)
  }
}

function collectNode(schema: Record<string, unknown>, value: unknown, bucket: RefBucket): void {
  const marker = schema['x-qua-ref']
  if (typeof marker === 'string') {
    collectByMarker(marker, value, bucket)
    return
  }
  if (Array.isArray(value)) {
    const items = schema.items
    if (isRecord(items)) {
      for (const item of value) collectNode(items, item, bucket)
    }
    return
  }
  if (isRecord(value)) {
    const props = isRecord(schema.properties) ? schema.properties : undefined
    if (!props) return
    for (const [key, propSchema] of Object.entries(props)) {
      if (!(key in value) || value[key] === undefined) continue
      if (!isRecord(propSchema)) continue
      collectNode(propSchema, value[key], bucket)
    }
  }
}

/** 按契约从参数里收集进事务前要装好的引用：别名（names）、块/日记 id（ids/dates）。 */
export function collectApiRefs(schema: Record<string, unknown>, args: unknown): { names: string[]; ids: string[]; dates: string[] } {
  const bucket: RefBucket = { names: [], ids: [], dates: [] }
  if (isRecord(args)) collectNode(schema, args, bucket)
  return {
    names: [...new Set(bucket.names)],
    ids: [...new Set(bucket.ids)],
    dates: [...new Set(bucket.dates)],
  }
}
