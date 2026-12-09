export interface ClickHouseQueryFilter {
  where?: string;
  queryParams: Record<string, unknown>;
}

/** Accumulates trusted SQL fragments while keeping every client value bound. */
export class ClickHouseFilter {
  private readonly wheres: string[] = [];
  readonly queryParams: Record<string, unknown> = {};

  add(clause: string, queryParams?: Record<string, unknown>) {
    this.wheres.push(clause);
    if (queryParams) Object.assign(this.queryParams, queryParams);
    return this;
  }

  equal(column: string, parameter: string, value: unknown) {
    if (value) this.add(`${column} = {${parameter}:String}`, { [parameter]: value });
    return this;
  }

  contains(column: string, parameter: string, value: unknown) {
    if (value) this.add(`ilike(${column}, {${parameter}:String})`, { [parameter]: `%${value}%` });
    return this;
  }

  timeRange(beginTime: unknown, endTime: unknown, endExclusive = false) {
    if (beginTime) {
      this.add("createTime >= toDateTime({beginTime:String})", { beginTime });
    }
    if (endTime) {
      this.add(`createTime ${endExclusive ? "<" : "<="} toDateTime({endTime:String})`, { endTime });
    }
    return this;
  }

  build(): ClickHouseQueryFilter {
    return {
      where: this.wheres.length ? this.wheres.join(" AND ") : undefined,
      queryParams: this.queryParams,
    };
  }
}

export function clickHousePagination(pageNo: unknown, pageSize: unknown) {
  const normalizedPageNo = Number(pageNo);
  const limit = Number(pageSize);
  return { pageNo: normalizedPageNo, limit, skip: (normalizedPageNo - 1) * limit };
}
