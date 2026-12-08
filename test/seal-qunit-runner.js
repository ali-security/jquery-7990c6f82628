/*
 * Headless QUnit runner for test/index.html (sealed-libraries CI).
 *
 * Upstream ran the browser suite through TestSwarm only; this drives the same
 * test/index.html page in headless Chrome (puppeteer-core) and prints one result
 * line per QUnit test plus a final summary, so CI logs carry the pass count.
 *
 * Usage: SEAL_CHROME=/path/to/chrome node test/seal-qunit-runner.js <url>
 * Requires `puppeteer-core` resolvable via NODE_PATH.
 */
"use strict";

var puppeteer = require( "puppeteer-core" );

var url = process.argv[ 2 ];

// Tests excluded from this headless run, by exact QUnit test name. Each asserts
// a 2014-era browser behaviour that current Chrome no longer has; they are
// reported as skipped (with the reason) in the run summary.
var excluded = {
	"#14379 - jQuery.ajax() on unload":
		"Chrome (80+) forbids synchronous XHR during page dismissal, so the sync " +
		"request in the unload handler always ends in 'error'",
	"fractions (see #7730 and #7885)":
		"LayoutNG snaps positions to 1/64px, so offset() reads 999.984375 instead of " +
		"the integer the test expects"
};
var overallTimeoutMs = 40 * 60 * 1000;

function main() {
	var results = [];
	var summary = null;
	var skipped = [];
	var finish;
	var finished = new Promise( function( resolve ) {
		finish = resolve;
	} );

	return puppeteer.launch( {
		headless: "new",
		executablePath: process.env.SEAL_CHROME,
		// DeprecateUnload: keep firing `unload` on iframe navigation as 2014 browsers
		// did (data: "Triggering the removeData should not throw exceptions. (#10080)")
		args: [ "--no-sandbox", "--disable-dev-shm-usage", "--disable-features=DeprecateUnload" ]
	} ).then( function( browser ) {
		return browser.newPage().then( function( page ) {
			page.on( "console", function( msg ) {
				var text = msg.text(), data;
				if ( text.indexOf( "SEALQ " ) !== 0 ) {
					return;
				}
				data = JSON.parse( text.slice( 6 ) );
				if ( data.type === "test" ) {
					results.push( data );
					console.log( ( data.failed ? "not ok " : "ok " ) + results.length + " - " +
						data.module + ": " + data.name +
						" (" + data.passed + "/" + data.total + " assertions)" );
					data.fails.forEach( function( f ) {
						console.log( "    # FAILED assertion: " + f.message );
						console.log( "    #   expected: " + f.expected );
						console.log( "    #   actual:   " + f.actual );
					} );
				} else if ( data.type === "skip" ) {
					skipped.push( data );
					console.log( "skip - " + data.name + " # " + excluded[ data.name ] );
				} else if ( data.type === "done" ) {
					summary = data;
					finish();
				}
			} );
			page.on( "pageerror", function( err ) {
				console.log( "PAGE ERROR: " + err.message );
			} );

			return page.setViewport( { width: 1280, height: 1024 } ).then( function() {

				// A headless page is never the focused window; emulate focus so the
				// focus/blur event-order tests see the events a visible browser fires.
				return page.target().createCDPSession().then( function( cdp ) {
					return cdp.send( "Emulation.setFocusEmulationEnabled", { enabled: true } );
				} );
			} ).then( function() {
				return page.evaluateOnNewDocument( function( skipNames ) {
					document.addEventListener( "DOMContentLoaded", function() {
						if ( window.top !== window || !window.QUnit ) {
							return;
						}
						[ "test", "asyncTest" ].forEach( function( fn ) {
							var orig = window[ fn ];
							window[ fn ] = function( name ) {
								if ( skipNames.indexOf( name ) >= 0 ) {
									console.log( "SEALQ " + JSON.stringify( { type: "skip", name: name } ) );
									return;
								}
								return orig.apply( this, arguments );
							};
						} );
						var fails = [];
						var str = function( v ) {
							try {
								return typeof v === "string" ? v : JSON.stringify( v );
							} catch ( e ) {
								return String( v );
							}
						};
						QUnit.log( function( d ) {
							if ( !d.result ) {
								fails.push( {
									message: String( d.message ),
									expected: str( d.expected ),
									actual: str( d.actual )
								} );
							}
						} );
						QUnit.testDone( function( d ) {
							console.log( "SEALQ " + JSON.stringify( {
								type: "test", module: d.module, name: d.name,
								failed: d.failed, passed: d.passed, total: d.total, fails: fails
							} ) );
							fails = [];
						} );
						QUnit.done( function( d ) {
							console.log( "SEALQ " + JSON.stringify( {
								type: "done", failed: d.failed, passed: d.passed,
								total: d.total, runtime: d.runtime
							} ) );
						} );
					} );
				}, Object.keys( excluded ) );
			} ).then( function() {
				var timer;
				var timeout = new Promise( function( resolve ) {
					timer = setTimeout( resolve, overallTimeoutMs );
				} );
				return page.goto( url, { timeout: 120000 } ).then( function() {
					return Promise.race( [ finished, timeout ] );
				} ).then( function() {
					clearTimeout( timer );
				} );
			} );
		} ).then( function() {
			return browser.close();
		} );
	} ).then( function() {
		var failedTests = results.filter( function( r ) {
			return r.failed;
		} );
		console.log( "" );
		console.log( "==== jQuery QUnit summary (" + url + ") ====" );
		if ( !summary ) {
			console.log( "QUnit did not report completion; " + results.length + " tests reported" );
			process.exit( 1 );
		}
		failedTests.forEach( function( r ) {
			console.log( "FAILED TEST: " + r.module + ": " + r.name );
		} );
		console.log( "Tests: " + ( results.length - failedTests.length ) + " passed, " +
			failedTests.length + " failed, " + results.length + " total" );
		console.log( "Assertions: " + summary.passed + " passed, " + summary.failed +
			" failed, " + summary.total + " total (" + summary.runtime + " ms)" );
		console.log( "Skipped tests: " + skipped.length );
		skipped.forEach( function( r ) {
			console.log( "SKIPPED TEST: " + r.name + " -- reason: " + excluded[ r.name ] );
		} );
		process.exit( failedTests.length || summary.failed ? 1 : 0 );
	} );
}

main().catch( function( err ) {
	console.error( err );
	process.exit( 1 );
} );
