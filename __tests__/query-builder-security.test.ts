import { describe, expect, it } from 'bun:test';
import { InvoiceQueryBuilder } from '../src/packages/api/invoices/invoice-query-builder';
import { Query } from '../src/types/enums/query';

describe('query builder security', () => {
	it('should keep a quote inside a query literal and encode the query parameter', () => {
		const queryBuilder = new InvoiceQueryBuilder('https://example.test/company/1', Query.Invoice);

		queryBuilder.whereCustomerId("O'Brien");

		const url = queryBuilder.build();
		const query = new URL(url).searchParams.get('query');

		expect(query).toBe("select * from invoice where CustomerRef = 'O\\'Brien'");
		expect(url).not.toContain(' ');
	});

	it('should reject a sort field that changes the query', () => {
		const queryBuilder = new InvoiceQueryBuilder('https://example.test/company/1', Query.Invoice);

		queryBuilder.setSearchOptions({ orderBy: { field: 'Id; drop', direction: 'DESC' } as never });

		expect(() => queryBuilder.build()).toThrow('Query field is not a safe identifier');
	});

	it('should query the next page without changing the caller search options', () => {
		const searchOptions = { maxResults: 1, page: 1 };
		const queryBuilder = new InvoiceQueryBuilder('https://example.test/company/1', Query.Invoice);

		queryBuilder.setSearchOptions(searchOptions);

		const nextPageUrl = queryBuilder.buildForNextPage();
		const nextPageQuery = new URL(nextPageUrl).searchParams.get('query');
		const currentQuery = new URL(queryBuilder.build()).searchParams.get('query');

		expect(searchOptions.page).toBe(1);
		expect(nextPageQuery).toContain('startposition 2');
		expect(currentQuery).toContain('startposition 1');
	});

	it('should reject a sort direction that is not ASC or DESC', () => {
		const queryBuilder = new InvoiceQueryBuilder('https://example.test/company/1', Query.Invoice);

		queryBuilder.setSearchOptions({ orderBy: { field: 'Id', direction: 'DESC; select' } as never });

		expect(() => queryBuilder.build()).toThrow('Query sort direction must be ASC or DESC');
	});
});
