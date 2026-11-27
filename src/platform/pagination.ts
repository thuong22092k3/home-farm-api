import {
  BadRequestException,
  CallHandler,
  ExecutionContext,
  NestInterceptor,
  UseInterceptors,
} from '@nestjs/common';
import { map } from 'rxjs';

export const paginationKeys = new Set([
  'page',
  'size',
  'sortBy',
  'sortDirection',
]);
const sortableFields = new Set(['id', 'createdAt', 'updatedAt']);
const sortText = (value: unknown) => (typeof value === 'string' ? value : '');

function integer(value: unknown, fallback: number, max: number, name: string) {
  if (value === undefined) return fallback;
  const parsed =
    typeof value === 'string' && /^[0-9]+$/.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > max) {
    throw new BadRequestException({
      success: false,
      code: 400,
      errorCode: 'COMMON-400',
      messageCode: 'error.common.invalid-pagination',
      message: `Invalid ${name}`,
      timestamp: Date.now(),
    });
  }
  return parsed;
}

class PaginationInterceptor implements NestInterceptor {
  constructor(private readonly resource: string) {}

  intercept(context: ExecutionContext, next: CallHandler<unknown[]>) {
    const { query } = context
      .switchToHttp()
      .getRequest<{ query: Record<string, unknown> }>();
    const page = integer(query.page, 1, Number.MAX_SAFE_INTEGER, 'page');
    const size = integer(query.size, 20, 100, 'size');
    const sortBy = query.sortBy ?? 'createdAt';
    const direction = query.sortDirection ?? 'DESC';
    if (
      typeof sortBy !== 'string' ||
      !sortableFields.has(sortBy) ||
      (direction !== 'ASC' && direction !== 'DESC')
    ) {
      throw new BadRequestException({
        success: false,
        code: 400,
        errorCode: 'COMMON-400',
        messageCode: 'error.common.invalid-pagination',
        message: 'Invalid sortBy or sortDirection',
        timestamp: Date.now(),
      });
    }
    return next.handle().pipe(
      map((items) => {
        const totalItems = items.length;
        const totalPages = Math.ceil(totalItems / size);
        const offset = (page - 1) * size;
        const factor = direction === 'ASC' ? 1 : -1;
        const sorted = [...items].sort((a, b) => {
          const left =
            typeof a === 'string'
              ? { id: a }
              : (a as Record<string, string | undefined>);
          const right =
            typeof b === 'string'
              ? { id: b }
              : (b as Record<string, string | undefined>);
          return (
            factor *
            (sortText(left[sortBy]).localeCompare(sortText(right[sortBy])) ||
              sortText(left.id).localeCompare(sortText(right.id)))
          );
        });
        const messageCode = `success.${this.resource}-loaded`;
        return {
          success: true,
          code: 200,
          messageCode,
          message: messageCode,
          data: sorted.slice(offset, offset + size),
          timestamp: Date.now(),
          page,
          size,
          totalItems,
          totalPages,
          hasNext: page < totalPages,
          hasPrevious: page > 1 && totalPages > 0,
        };
      }),
    );
  }
}

export const Paginated = (resource: string) =>
  UseInterceptors(new PaginationInterceptor(resource));
