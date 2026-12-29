# CSVStatsCalculator

Calculates statistical summaries for numeric columns in a CSV string.

## Architecture
Single-function module that takes a string input and returns a structured object via synchronous computation.

## Dependencies
None (Pure ES2022)

## Usage Directive
Provide a CSV string. The function parses the header and rows to calculate row counts and min, max, and average values for all numeric columns.
