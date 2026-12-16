let LogTest;

// If this is true, the test will stop when the first error is encountered.
let StopOnFirstError = false;
// If this is true, report, but do not count the expStatus test.
let SkipExpStatus = false;
// If this is set, only tests which names satisfy this regex will be executed.
let ExecutedTestsRegexp = null;
//let ExecutedTestsRegexp = /^3\./;
// The test specifications to run
let TestSets = [
	'test/testcases-settings.tsv',
	'test/testcases-updatelinks.tsv',
	'test/testcases-sync.tsv',
	'test/testcases-dragdrop.tsv',
	'test/testcases-filter.tsv',
];

// Mock implementations {{{

// Create an object to register and wait for Promisses.
function CreateReady() {
	// The first start() creates a _promise, the last stop() resolves it.
	let _promise = null;
	let _pending = false;
	// wait() waits for the current _promise.
	// If wait() is called before start(), wait() will create the _pending
	// _promise and wait for it. In that case, start() will add an element
	// to _starts.
	// wait_pending() will only wait if a _promise exists.

	// Start/stop can be nested and _starts has the current nesting depth.
	// Array with timestamps of start().
	let _starts = [];

	function renderStarts() {
		let s = 'Started [';
		if (_starts.length <= 0) {
			s += ']';
		} else {
			let prev = _starts[0];
			s += prev.toLocaleTimeString();
			prev = prev.valueOf();
			for (let i = 1; i < _starts.length; ++i) {
				let next = _starts[i].valueOf();
				s += ' +' + (next - prev);
				prev = next;
			}
			s += ']';
		}
		return s;
	}

	function renderWaited(t1, t2) {
		return 'Waited ' + (t2 - t1) + ' msec';
	}

	function start() {
		let now = new Date();
		let msg;
		if (_starts.length <= 0) {
			// Create a new Promise
			if (!_promise) {
				msg = 'Start new Promise';
				_promise = new PendingPromise();
			} else if (!_pending) {
				msg = 'Start new Promise';
				_promise = new PendingPromise();
			} else {
				msg = 'Start, Promise already created';
			}
			_pending = true;
			_starts = [ now ];
		} else {
			// Add nested start-stop pair
			_starts.push(now);
			msg = 'Start count ' + _starts.length;
		}
		msg += ' (' + renderStarts() + ')';
		LogTest.debug(msg);
	}

	function stop() {
		let now = new Date();
		let msg;
		if (_starts.length <= 0) {
			// No Promise pending
			LogTest.error('Stop, but nothing started');
			console.trace();
		} else if (_starts.length == 1) {
			// This is the last
			msg = 'Stop last, resolve Promise';
			_promise.resolve(true);
			_pending = false;
			let started = _starts.pop();
			msg += ' (' + renderWaited(started, now) + ')';
		} else {
			msg = 'Stop count ' + _starts.length;
			let started = _starts.pop();
			msg += ' (' + renderWaited(started, now) + ')';
		}
		if (msg) LogTest.debug(msg);
	}

	async function wait() {
		if (!_promise) {
			// There is no Promise, create a new one and wait on it
			_promise = new PendingPromise();
			_pending = true;
			LogTest.debug('Wait for new Promise');
			await _promise;
			LogTest.debug('Finished waiting for new Promise');
		} else if (!_pending) {
			// There is a Promise, but it has already been resolved
			LogTest.debug('Existing Promise already resolved');
		} else {
			// There is a pending Promise
			LogTest.debug('Wait for existing Promise');
			await _promise;
			LogTest.debug('Finished waiting for existing Promise');
		}
	}

	async function wait_pending() {
		if (!_promise) {
			// There is no Promise, there's nothing to wait for
			LogTest.debug('Promise not started, skip waiting');
		} else {
			// Do the normal wait
			await wait();
		}
	}

	return {
		start : start,
		stop : stop,
		wait : wait,
		wait_pending : wait_pending,
		toString : renderStarts,
	};
}

// Create an object to emulate LocalStorage that can be cleared.
function CreateStorage() {
	let _data = {};
	let _onreset = [];

	function getItem(key) {
		let value = _data[key];
		LogTest.log('Get LocalStorage[' + key + ']: ' + renderValue(value));
		return value;
	}

	function setItem(key, value) {
		LogTest.log('Set LocalStorage[' + key + '] = ' + renderValue(value));
		return _data[key] = value;
	}

	function removeItem(key) {
		LogTest.log('Remove LocalStorage[' + key + ']');
		delete _data[key];
	}

	function clear() {
		LogTest.log('Clear all keys in LocalStorage');
		_data = {};
		reset();
	}

	function reset() {
		for (let i = 0; i < _onreset.length; ++i) _onreset[i]();
	}

	function onreset(callback) {
		_onreset.push(callback);
	}

	function log() {
		LogTest.debug('Contents of LocalStorage', _data);
	}

	let storage = {
		getItem : getItem,
		setItem : setItem,
		removeItem : removeItem,
		clear : clear,
		reset : reset,
		onreset : onreset,
		log : log,
	};
	return storage;
}

// Create an object to emulate a QueryString can be changed.
function CreateQueryString(queryString) {
	let _queryString = queryString;
	let _onreset = [];

	function get() {
		return _queryString;
	}

	function set(value) {
		_queryString = value;
		LogTest.log('Set QueryString to \'' + _queryString + '\'');
		reset();
	}

	function clear() {
		change('');
	}

	function reset() {
		for (let i = 0; i < _onreset.length; ++i) _onreset[i]();
	}

	function onreset(callback) {
		_onreset.push(callback);
	}

	let storage = {
		get : get,
		set : set,
		clear : clear,
		reset : reset,
		onreset : onreset,
	};
	return storage;
}

// Create an object that emulates the content of multiple files that are updated
// with GET and POST.
function CreateRemoteFile(timeout = 100) {
	let _entries = {};

	function clear() {
		LogTest.log('Clear all RemoteFile entries');
		_entries = {};
	}

	// Some common HTTP response status codes.
	let HttpResponseCodes = {
		S200 : 'Ok',
		S400 : 'Bad Request',
		S401 : 'Unauthorized',
		S403 : 'Forbidden',
		S404 : 'Not Found',
		S405 : 'Method Not Allowed',
		S412 : 'Precondition Failed',
		S413 : 'Content Too Large',
		S500 : 'Internal Server Error',
	};
	function getStatusText(status) {
		let key = 'S' + status;
		return (key in HttpResponseCodes) ? HttpResponseCodes[key] : 'Mock Status Text';
	}

	// Get the remote file name from the url/headers
	function getName(url, headers) {
		//LogTest.devlog('RemoteFile: URL=' + url + ', Headers=', headers);
		// Check if 'x-name' occurs in headers
		if (headers) {
			for (let i = 0; i < headers.length; ++i) {
				if (headers[i][0] == 'x-name') {
					return headers[i][1];
				}
			}
		}
		// Check if url contains a basename
		if (url) {
			url = url.replace(/[?#].*/, '');  //remove querystring and fragment
			let name = url.replace(/.*\//, '');  //remove all but the last name
			if (name != '') {
				return name;
			}
		}
		// Return the default
		return 'links.txt';
	}

	// Get the response entry for the specified name.
	// If name does not exist, create a new entry. If storeNew==true, a
	// new entry is also stored.
	function getEntry(name, storeNew) {
		let entry = _entries[name];
		if (entry == null) {
			let def = _entries['default.txt'];
			if (def) {
				// Make a copy of default
				LogTest.debug(`RemoteFile: Copy 'default.txt' to '${name}'`);
				entry = {
					getStatus: def.getStatus,
					postStatus: def.postStatus,
					name: name,
					content: def.content,
					nextResponses: [],
				};
				for (let i = 0; i < def.nextResponses.length; ++i) {
					entry.nextResponses.push(def.nextResponses[i]);
				}
			} else {
				// Create an empty entry
				LogTest.debug(`RemoteFile: Create empty entry for '${name}'`);
				entry = {
					getStatus: 404,
					postStatus: 200,
					name: name,
					content: '',
					nextResponses: [],
				};
			}
			if (storeNew) {
				_entries[name] = entry;
			}
		}
		return entry;
	}

	// Returns Promise that simulates a GET.
	function getGetResponse(url, headers, body) {
		let name = getName(url, headers);
		let entry = getEntry(name, false);
		if (entry.getStatus == 9000) {
			LogTest.log('GET not available, return null');
			return null;
		}
		return getGetResponseAsync(name, entry);
	}
	async function getGetResponseAsync(name, entry) {
		// Wait a bit
		await sleep(timeout);
		// Check special test cases
		if (entry.getStatus == 9001) {
			LogTest.log('GET no respone, throw exception');
			throw 'GET has no response';
		}
		// Assemble response
		let rsp = {
			status     : entry.getStatus,
			statusText : getStatusText(entry.getStatus),
			text       : entry.content,
			eTag       : calcETag(entry.content),
		};
		// If we have a multi-response, move to the next
		if (entry.nextResponses.length > 0) {
			entry.content = entry.nextResponses.shift();
			LogTest.debug(`Activate next response '${renderValue(entry.content)}'`);
		}
		// Return response
		LogTest.debug(`GET RemoteFile for '${name}': status '${rsp.status} (${renderValue(rsp.text)})`);
		return rsp;
	}

	// Returns Promise that simulates a POST.
	function getPostResponse(url, headers, body) {
		//LogTest.devlog('POST headers', headers);
		let name = getName(url, headers);
		let entry = getEntry(name, true);
		if (entry.getStatus == 9000) {
			LogTest.log('POST not available, return null');
			return null;
		}
		return getPostResponseAsync(name, entry, headers, body);
	}
	async function getPostResponseAsync(name, entry, headers, body) {
		// Wait a bit
		await sleep(timeout);
		// Check special test cases
		if (entry.postStatus == 9001) {
			LogTest.log('POST no respone, throw exception');
			throw 'POST has no response';
		}
		// Check ETag (compare code in data.php)
		let prevETag = null;
		if (headers) {
			for (let i = 0; i < headers.length; ++i) {
				if (headers[i][0].toLowerCase() == 'if-match') {
					prevETag = headers[i][1];
					break;
				}
			}
		}
		let eTagValid = true, result = `POST If-Match (${prevETag}) `;
		if (prevETag === null) {
			// No check, allow all
			result += 'not in request';
		} else if (prevETag === CleanTagInvalid) {
			// Save from an 'invalid' situation, match all
			result += 'matches always';
		} else {
			if (prevETag === CleanTagEmpty) {
				// Check file is empty
				if (entry.content === '') {
					result += '& file is empty';
				} else {
					eTagValid = false;
					result += '& file not empty';
				}
			} else {
				if (entry.content === '') {
					// No content, nothing to overwrite
					result += '& file is empty';
				} else {
					// Calculate current ETag and compare
					let eTag = calcETag(entry.content);
					if (prevETag === eTag) {
						result += `matches non-empty file ETag ${eTag}`;
					} else {
						eTagValid = false;
						result += `does not match ETag ${eTag}`;
					}
				}
			}
		}
		result += ` -> ${eTagValid ? 'valid' : 'invalid'}`;
		LogTest.log(result);
		// Prepare response
		let rsp;
		if (eTagValid) {
			// Update emulated file
			if (entry.postStatus == 200) {
				if (entry.getStatus == 404) entry.getStatus = 200;
				entry.content = body;
			}
			// Assemble response
			let eTag = calcETag(entry.content);
			rsp = {
				status     : entry.postStatus,
				statusText : getStatusText(entry.postStatus),
				text       : '',
				eTag       : eTag,
			};
		} else {
			// Assemble 412 response
			rsp = {
				status     : 412,
				statusText : getStatusText(412),
				text       : '',
			};
		}
		// If we have a multi-response, move to the next
		if (entry.nextResponses.length > 0) {
			entry.content = entry.nextResponses.shift();
			LogTest.debug(`Activate next response '${renderValue(entry.content)}'`);
		}
		// Return response
		LogTest.debug(`POST RemoteFile for '${name}': Status ${rsp.status} (${renderValue(body)})`);
		return rsp;
	}

	// Set the contents from the value for the next request.
	// The value is interpreted as follows:
	// - 'NOT_EXIST': Emulate file that does not exist yet, but will after
	//   upload
	// - 'DEFAULT_LINKS': Value of DefaultLinks
	// - 'NO_NETWORK': Special error 9000 that will return null on down/upload.
	// - 'NO_LOAD_RSP': Special error 9001 to throw exception on download.
	// - 'NO_SAVE_RSP': Special error 9001 to throw exception on upload.
	// - nnn: Return this numeric status, sets content to empty
	// - nnn/nnn: Return separate numeric status for GET/POST.
	// - +string/string...: Content that changes after every GET or POST.
	//   This can be used to simulate 412 behavior. Strings may be empty.
	// - any other string: Contents of the emulated file
	// If name is set, use that filename, otherwise use UrlResolver.getLoadName() or 'default.txt';.
	function setContent(value, name = null) {
		if (name == null) name = UrlResolver.getLoadName() ?? 'default.txt';
		if (value == null) {
			// Do not change content
			LogTest.debug(`No change in RemoteFile for '${name}'`);
			return;
		}
		let entry = getEntry(name, true);
		let m;
		let result;
		if (value == 'NO_NETWORK') {
			entry.getStatus = 9000;
			entry.postStatus = 9000;
			entry.content = '';
			result = value;
		} else if (value == 'NO_LOAD_RSP') {
			entry.getStatus = 9001;
			entry.postStatus = 200;
			entry.content = '';
			result = value;
		} else if (value == 'NO_SAVE_RSP') {
			entry.getStatus = 200;
			entry.postStatus = 9001;
			entry.content = '';
			result = value;
		} else if (value == 'NOT_EXIST') {
			entry.getStatus = 404;
			entry.postStatus = 200;
			entry.content = '';
			result = entry.getStatus;
		} else if (value == 'DEFAULT_LINKS') {
			entry.getStatus = 200;
			entry.postStatus = 200;
			entry.content = DefaultLinks;
			result = 'DefaultLinks';
		} else if (value.match(/^\d{3}$/)) {
			entry.getStatus = value.valueOf();
			entry.postStatus = value.valueOf();
			entry.content = '';
			result = entry.getStatus;
		} else if (m = value.match(/^\s*(\d{3})(?:\s*\/\s*(\d{3}))?\s*$/)) {
			entry.getStatus = m[1].valueOf();
			entry.postStatus = ((m.length >= 2) ? m[2] : m[1]).valueOf();
			let canRead = entry.getStatus == 200;
			let canWrite = entry.postStatus == 200;
			if (canRead) {
				entry.content = canWrite ? 'RW_FILE' : 'RO_FILE';
			} else {
				entry.content = '';
			}
			result = `${entry.getStatus}/${entry.postStatus} ` + renderValue(entry.content);
		} else if (m = value.match(/^\s*\+(.*\/.*?)\s*$/)) {
			let values = m[1];
			entry.getStatus = 200;
			entry.postStatus = 200;
			let multi = values.split('/');
			result = `${multi.length} values (${renderValue(values)})`;
			if (multi.length > 0) entry.content = multi.shift();
			entry.nextResponses = multi;
		} else {
			entry.getStatus = 200;
			entry.postStatus = 200;
			entry.content = value;
			result = renderValue(entry.content);
		}
		LogTest.debug(`Set RemoteFile '${name}': ${result}`);
	}

	// Get the contents of the specified name.
	// If name is not specified, use UrlResolver.getLoadName() or 'default.txt'.
	function getContent(name = null) {
		if (name == null) name = UrlResolver.getLoadName() ?? 'default.txt';
		let entry = getEntry(name, false);
		let result = `${entry.getStatus}/${entry.postStatus} `;
		result += renderValue((entry.content === DefaultLinks) ? 'DefaultLinks' : entry.contents);
		LogTest.debug(`Get RemoteFile '${name}': ${result}`);
		return (entry.getStatus == 200) ? entry.content : null;
	}

	let obj = {
		download : {
			response : getGetResponse,
		},
		upload : {
			response : getPostResponse,
		},
		set : setContent,
		content : getContent,
		clear : clear,
	};
	return obj;
}

// Create an object that can update and close the Settings pane.
function CreateSettingsChanger() {
	let _config = null;
	let _options = [];
	let _action = 'cancel';  //'save', 'clear', 'cancel' or 'open'
	let _openPanel = null;

	// Update the open SettingsPanel, represented by its controls in the arguments,
	// with the settings previously stored in this object.
	async function update(configControl, loadOptionEntries, saveOptionEntries, hideFunction) {
		// Wait a bit
		await sleep(300);

		if (_action == 'open') {
			LogTest.debug('ChangeSettings: Keep Settings open');
			_openPanel = {
				configControl : configControl,
				loadOptionEntries : loadOptionEntries,
				saveOptionEntries : saveOptionEntries,
				hideFunction : hideFunction,
			};
			HOOK_Ready.stop();  //trigger continuation of test case
		} else {
			await finishUpdate(configControl, loadOptionEntries, saveOptionEntries, hideFunction);
		}
	}

	// Update a previously opened SettingsPanel, represented by the fields in _openPanel,
	// with the settings currently stored in this object.
	async function updateOpenPanel() {
		// Reserve the Ready semaphore
		HOOK_Ready.start();

		// Wait a bit
		await sleep(300);

		// Finish the update with the open panel and the new values
		await finishUpdate(_openPanel.configControl, _openPanel.loadOptionEntries, _openPanel.saveOptionEntries, _openPanel.hideFunction);
	}

	async function finishUpdate(configControl, loadOptionEntries, saveOptionEntries, hideFunction) {
		// Change the controls
		let msg = 'ChangeSettings: ' + _action + ' settings for:';
		if (_config != null && configControl != null) {
			configControl.value = _config;
			msg += ' config';
		}
		let j = 0, count = 0;
		for (let i = 0; i < loadOptionEntries.length; ++i) {
			if (j < _options.length) {
				let v = _options[j];
				if (v) {
					let ctl = loadOptionEntries[i].entry;
					ctl?.onfocus();  //in case the contents is hidden
					let old = ctl.value;
					ctl.value = v;
					LogTest.debug(`ChangeSettings: Set loadOptionEntries[${i}] to '${old}' -> '${v}'`);
					++count;
				}
			}
			++j;
		}
		for (let i = 0; i < saveOptionEntries.length; ++i) {
			if (j < _options.length) {
				let v = _options[j];
				if (v) {
					let ctl = saveOptionEntries[i].entry;
					ctl?.onfocus();  //in case the contents is hidden
					let old = ctl.value;
					ctl.value = v;
					LogTest.debug(`ChangeSettings: Set saveOptionEntries[${i}] to '${old}' -> '${v}'`);
					++count;
				}
			}
			++j;
		}
		msg += ' ' + count + ' options';
		LogTest.log(msg);

		// Wait a bit more
		await sleep(500);

		// Call the hideSettings
		if (_action == 'save') {
			await hideFunction(true);
			_openPanel = null;
		} else if (_action == 'clear') {
			await hideFunction('clear');
			_openPanel = null;
		} else if (_action == 'cancel') {
			await hideFunction(false);
			_openPanel = null;
		} else {
			LogTest.error('Unknown _action in HOOK_ChangeSettings.update(): ' + _action);
		}
	}

	function setConfig(text) {
		LogTest.log('ChangeSettings: setConfig: ', renderValue(text));
		_config = text;
	}

	function setOptions(options) {
		LogTest.log('ChangeSettings: setOptions: ', options);
		_options = options;
	}

	function setAction(action) {
		LogTest.log('ChangeSettings: setAction: ', renderValue(action));
		_action = action;
	}

	let obj = {
		update : update,
		updateOpenPanel : updateOpenPanel,
		setConfig : setConfig,
		setOptions : setOptions,
		setAction : setAction,
		isOpen : () => _openPanel != null,
	};
	return obj;
}

// }}}

// Utility functions {{{

function renderValue(value) {
	if (value == null) {
		return '<null>';
	} else if (typeof value == 'string') {
		return '\'' + value.substring(0, 500) + '\' (' + value.length + ' chars)';
	} else {
		return value;
	}
}

// Compare a and b if they were links. This is basically a string-compare, but
// with the following changes:
// - Harmonize line breaks (replace \r\n by single \n)
// - Remove trailing line breaks
// Returns true if equal
function linksEqual(a, b) {
	if (a === undefined && b === undefined) return true;  //both are undefined
	if (a === null && b === null) return true;  //both are null
	if (a == null || b == null) return false;  //only 1 is null or undefined
	// Now both are set, clean them up
	a = a.replaceAll(/\r?\n\r?|\r/g, '\n');
	b = b.replaceAll(/\r?\n\r?|\r/g, '\n');
	a = a.replace(/[\r\n]+$/, '');
	b = b.replace(/[\r\n]+$/, '');
	return a === b;
}

async function sleep(timeout) {
	let promise = new PendingPromise();
	window.setTimeout(() => promise.resolve(true), timeout);
	await promise;
}

// Wait until the eventloop has been processed.
async function wait() {
	// sleep() posts a timer event at the end of the eventloop
	await sleep(0);
}

// Find first item with specified name (for a link) or first line (for text).
function findItemWithTarget(str) {
	if (RenderedItems == null || RenderedItems.length <= 0) return null;

	for (let i = 0; i < RenderedItems.length; ++i) {
		let item = RenderedItems[i];
		if (item.link.type === 'link') {
			if (item.link.name == str) {
				return item;
			}
		} else if (item.link.type === 'text') {
			if (item.link.lines.length > 0 && item.link.lines[0] == str) {
				return item;
			}
		}
	}
	return null;  //no Item found
}

// Calculate a simple ETag for this contents.
// Keep it simple for test clarity and predictability.
function calcETag(contents) {
	let len = contents.length;
	let sum = 0;
	for (let i = 0; i < len; ++i) {
		sum += contents.charCodeAt(i);
	}
	return len + '-' + sum;
}

// Create a Key Event that can be used in testing.
function createKeyEvent(key) {
	let code;
	if (key == 'Enter') code = 13;
	else if (key == 'Escape') code = 27;
	else code = key.charCodeAt(0);
	let _preventDefault = false, _stopPropagation = false;
	let ev = {
		// Key definition
		key: key,
		code: code,
		altKey: false,
		ctrlKey: false,
		metaKey: false,
		shiftKey: false,
		// PreventDefault handling
		preventDefault: () => _preventDefault = true,
		getPreventDefault: () => _preventDefault,
		getDoDefault: () => !_preventDefault,
		// StopPropagation handling
		stopPropagation: () => _stopPropagation = true,
		getStopPropagation: () => _stopPropagation,
		getDoPropagation: () => !_stopPropagation,
		// Extra functions
		isControl: () => code < 32,
	};
	return ev;
}

// }}}

// Initialization {{{

// Set up the hooks
HOOK_Init = initTests;
HOOK_Run = doTests;
HOOK_Ready = CreateReady();
HOOK_QueryString = CreateQueryString('?links=test-config');
HOOK_LocalStorage = CreateStorage();
let remoteFile = CreateRemoteFile();
HOOK_Download = remoteFile.download;
HOOK_Upload = remoteFile.upload;
HOOK_ChangeSettings = CreateSettingsChanger();

let CurrTestCtl = null;

function initTests() {
	// Create the special logger
	LogTest = CreateLogger();
	LogTest.defineLevel('error', 0, 'color:#AA0000;background:#FFDDDD');
	LogTest.defineLevel('warn', 0, 'color:#999900;background:#FFFFCC');
	LogTest.defineLevel('important', 1, 'color:#006666;background:#FFFFCC');
	LogTest.defineLevel('log', 2, 'color:black;background:#FFFFCC');
	LogTest.defineLevel('debug', 3, 'color:#666666;background:#FFFFCC');
	LogTest.setLevel();

	// Add subtitle to display current test
	let title = document.getElementById('Title');
	CurrTestCtl = document.createElement('h2');
	title.parentNode.insertBefore(CurrTestCtl, title.nextSibling);

	LogTest.important('Init Tests');
}

// }}}

// Read Tests {{{

let KnownColumns = [
	'name',
	'skipInit',
	'iniOverrideArg', 'iniLoadArg', 'iniSaveArg',
	'iniLinks', 'iniRemoteFile', 'iniCleanLinks',
	'expLinks', 'expRemoteFile', 'expCleanLinks',
	'expNumItems',
	'expDispLinks', 'expUplDisabled', 'expConflict', 'expStatus',
	'cnfAction', 'cnfLinks', 'cnfLoadOpt1', 'cnfLoadOpt2', 'cnfSaveOpt',
	'dropSource', 'dropWhere', 'dropTarget',
	'filterShow', 'filter',
];

async function readTests(url) {
	LogTest.important('Read test cases from ' + url);
	let test_cases = [];
	let rsp = await fetch(url, { cache: 'no-cache' });
	if (rsp == null) {
		LogTest.error('No response');
		return test_cases;
	}
	if (rsp.status != 200) {
		LogTest.error('No data: status ' + rsp.status);
		return test_cases;
	}
	let contents = await rsp.text();
	//LogTest.devlog(contents);
	let records = contents.split(/[\r\n]+/);  //split in lines
	let names = null;
	for (let r = 0; r < records.length; ++r) {
		let record = records[r];
		if (record.match(/^\s*(?:#|;|\/\/|$)/)) {
			// Empty or comment line
			continue;
		}
		let fields = record.split(/\t/);  //split in fields
		// Check appropriate length
		if (fields.length <= 1) {
			// Should have more than 1 field
			LogTest.error('Invalid record: ' + record);
			if (StopOnFirstError) return test_cases;
			continue;
		}
		if (names == null) {
			// Take first line as headings
			names = [];
			let checkNames = [];
			for (let n = 0; n < fields.length; ++n) {
				let tags = getMultiTags(fields[n]);
				if (tags) {
					// Is multi-valued
					let multiName = [];
					for (let t = 0; t < tags.length; ++t) {
						let tag = tags[t];
						let name = getMultiValue(fields[n], tag);
						multiName.push({ tag: tag, name: name });
						checkNames.push(name);
					}
					names.push(multiName);
				} else {
					// Is single valued
					let name = fields[n];
					names.push(name);
					checkNames.push(name);
				}
			}
			LogTest.log('Number of columns: ' + names.length);
			//LogTest.devlog('Column names: ', names);
			for (let n = 0; n < checkNames.length; ++n) {
				let name = checkNames[n];
				if (!KnownColumns.includes(name)) {
					LogTest.error(`Unknown column name: '${name}'`);
					return test_cases;
				}
			}
		} else {
			// Check length of data
			if (fields.length != names.length) {
				LogTest.error('Invalid number of fields: ' + fields.length);
				if (StopOnFirstError) return test_cases;
				continue;
			}
			// Create entry
			let entry = {};
			let addEntry = (name, value) => {
				// Unescape
				value = value.replace(/^("?)(.*)\1$/, '$2');  //remove surrounding double quotes
				value = value.replaceAll(/""/g, '"');  //un-escape double quotes "" -> "
				value = value.replaceAll(/\\"/g, '"');  //un-escape double quotes \" -> "
				value = value.replaceAll(/\\n/g, '\n');  //un-escape linefeed \\n -> \n
				value = value.replaceAll(/\\r/g, '\r');  //un-escape carriage return \\r -> \r
				value = value.replaceAll(/\\t/g, OneIndent);  //replace tabs \\t -> OneIndent
				value = value.replaceAll(/\\e/g, '\x1B'); b //replace Escape
				// Perform '~' shorthand (to avoid many \n\t)
				let m = value.match(/^~(.*)$/s);  //indicates this shorthand syntax
				if (m) {
					value = m[1].split(/~/)  //split lines
						.map(line => line
							// Replace leading '.' with indent
							.replace(/^(\.+)/, m => OneIndent.repeat(m.length))
							// Replace "text" with text block
							.replace(/^(\s*)"(.*)"$/s, (_, s, t) => `${s}!text\n${t}\n${s}!endtext`)
						).join('\n');
				}
				// Check special words (all capitals)
				// Booleans
				if (value == 'TRUE') value = true;
				else if (value == 'FALSE') value = false;
				// Predefined strings
				else if (value == 'DEFAULT_LINKS') value = DefaultLinks;
				else if (value == 'EMPTY') value = '';
				// NULL->null; empty is as if it was not defined.
				else if (value == 'NULL') value = null;
				else if (value == '') value = undefined;
				// Set field value (and type)
				entry[name] = value;
			};
			for (let j = 0; j < fields.length; ++j) {
				let name = names[j];
				let value = fields[j];
				//LogTest.devlog(name);
				if (Array.isArray(name)) {
					// Is multi-valued
					for (let n = 0; n < name.length; ++n) {
						let v = getMultiValue(value, name[n].tag);
						addEntry(name[n].name, v);
					}
				} else {
					// Is single value
					addEntry(name, value);
				}
			}
			test_cases.push(entry);
		}
	}
	LogTest.log('Number of test cases: ' + test_cases.length);
	//LogTest.devlog(test_cases);
	return test_cases;
}

// A value can be a multi-value by using |+...+| and |-...-| syntax. When this
// is present, this function returns an array with tags as keys (here '+' and
// '-') and its associated value. There is also a 'default' key with the value
// with all tags removed.
// Note this syntax is prepared to support extensions like |n...n| with n a
// number.
// When there are only 2 tags (like +-), the syntax |-...|...+| can be used to
// mean |-...-||+...+|.
// Examples:
// - A|-B-|C      : '-' -> 'ABC'; default -> 'AC'
// - A|+B+|C      : '+' -> 'ABC'; default -> 'AC'
// - A|-B-||+C+|D : '-' -> 'ABD'; '+' -> 'ACD'; default -> 'AD'
// - A|-B|C+|D    : equivalent to A|-B-||+C+|D
// - A|+C|B-|D    : equivalent to A|-B|C+|D

const ReTags = /\|(.)([^|]*)\1\|/gu;  //match |n...n| and return all 'n' and value

function normalizeMultiValue(value) {
	// Expand short syntax
	// |-...|...+| -> |-...-||+...+|
	let val = value.replaceAll(/\|-([^|]*)\|([^|]*)\+\|/gu, '|-$1-||+$2+|')
	// |+...|...-| -> |+...+||-...-|
		.replaceAll(/\|\+([^|]*)\|([^|]*)-\|/gu, '|+$1+||-$2-|');
	return val;
}

// Return all non-default tags in value. Returns null if no tags.
function getMultiTags(value) {
	let val = normalizeMultiValue(value);
	// Discover the tags
	let tags = [];
	let ms = val.matchAll(ReTags);
	//LogTest.devlog(ms);
	for (const m of ms) {
		tags.push(m[1]);
	}
	if (tags.length > 0) {
		LogTest.debug(`${value}: MultiValue tags: ${tags}`);
		return tags;
	} else {
		return null;
	}
}

// Take value and return the variant for the specified tag.
function getMultiValue(value, tag) {
	let val = normalizeMultiValue(value);
	val = val.replaceAll(ReTags, (_, t, v) => t === tag ? v : '');
	//LogTest.devlog(`${value}: MultiValue for tag '${tag}': ${val}`);
	return val;
}

// }}}

// Execute tests {{{

async function executeTest(data) {
	let result = {
		skipped: 0,
		errors: 0,
	};

	// Suspend status messages to no pollute the status messages with
	// test instrumentation
	let saveAddStatus = addStatus;
	let suspendStatus = () => addStatus = () => {};
	let resumeStatus = () => addStatus = saveAddStatus;
	suspendStatus();

	if (data.name.match(/^\s*(?:#|;|\/\/)/)) {
		// This name starts with a comment character
		LogTest.important('Skip Test ' + data.name);
		result.skipped++;
		return result;
	} else if (ExecutedTestsRegexp != null && !data.name.match(ExecutedTestsRegexp)) {
		// This name is not in the Regexp
		LogTest.important('Skip Test ' + data.name);
		result.skipped++;
		return result;
	}

	LogTest.important('Test ' + data.name + ': Prepare');
	LogTest.debug('Test data', data);
	if (CurrTestCtl) CurrTestCtl.textContent = data.name;

	// Determine 'todo' flags
	// Options of SkipInit:
	//           | Clear        | Clear       | Set URL   | Page    | Page
	//           | LocalStorage | RemoteFiles | Arguments | Loading | Update
	// ----------|--------------|-------------|-----------|---------|--------
	//  <none>   | -            | -           | -         | -       | -
	//  LOC-STOR | Skip         | -           | -         | -       | -
	//  R-FILES  | -            | Skip        | -         | -       | -
	//  KEEP     | Skip         | Skip        | -         | -       | -
	//  NO-LOAD  | -            | -           | -         | Skip    | -
	//  NO-INIT  | -            | -           | -         | Skip    | Skip
	//  CONTINUE | Skip         | Skip        | Skip      | Skip    | Skip
	//  -: Perform the default action
	let doClearStorage = !data.skipInit?.match(/LOC-STOR|KEEP|CONTINUE/);
	let doClearRemote = !data.skipInit?.match(/R-FILES|KEEP|CONTINUE/);
	let doSetArgs = !data.skipInit?.match(/CONTINUE/);
	let doLoad = !data.skipInit?.match(/NO-LOAD|NO-INIT|CONTINUE/);
	let doUpdate = !data.skipInit?.match(/NO-INIT|CONTINUE/);

	let doSetLocalLinks = data.iniLinks !== undefined;
	let doSetCleanLinks = data.iniCleanLinks !== undefined;
	let doSetRemoteFile = data.iniRemoteFile !== undefined;
	let doConfigAction = data.cnfAction != null;
	let doDrop = data.dropSource != null || data.dropWhere != null || data.dropTarget != null;
	let doFilter = data.filter !== undefined;

	let doResetStorage = doLoad, doResetArgs = doLoad;  //Always a reset when loading

	// Clear storage
	if (doClearStorage) {
		LogTest.log('Test ' + data.name + ': Clear LocalStorage');
		HOOK_LocalStorage.clear();
	}
	if (doClearRemote) {
		LogTest.log('Test ' + data.name + ': Clear RemoteFile');
		remoteFile.clear();
	}

	// Start with the correct QueryString to get the right ConfigName
	if (doSetArgs) {
		LogTest.log('Test ' + data.name + ': Set QueryString');
		let qs = [];
		if (data.iniOverrideArg != null) qs.push('links-override=' + data.iniOverrideArg);
		if (data.iniLoadArg != null) qs.push('links=' + data.iniLoadArg);
		if (data.iniSaveArg != null) qs.push('save=' + data.iniSaveArg);
		if (qs.length > 0) qs = '?' + qs.join('&'); else qs = '';
		HOOK_QueryString.set(qs);  //triggers re-evaluation of ConfigLoadKey and UsedLoadConfigName
		//LogTest.devlog('ConfigLoadKey after clear: \'' + UrlResolver.getConfigLoadKey() + '\'');
		doResetArgs = true;
	}

	// Set the initial LocalLinks and CleanLinks
	if (doSetLocalLinks) {
		LogTest.log('Test ' + data.name + ': Set initial Links');
		doResetStorage = true;
		if (data.iniLinks != null) Data.writeLocalLinks(data.iniLinks);
		doResetArgs = true;  //triggers re-evaluation of preliminary/download/fallback
	}
	if (doSetCleanLinks) {
		LogTest.log('Test ' + data.name + ': Set initial CleanLinks');
		doResetStorage = true;
		if (data.iniCleanLinks != null) {
			let cleanLinks = data.iniCleanLinks, isInvalid = false;
			let m = data.iniCleanLinks.match(/^INVALID(?:\s+(.*))?/);
			if (m) {
				cleanLinks = m[1] ?? '';
				isInvalid = true;
				//LogTest.devlog(`INVALID ${cleanLinks}`);
			}
			if (cleanLinks === '') {
				Data.writeCleanLinks('', CleanTagEmpty);
			} else {
				Data.writeCleanLinks(cleanLinks, calcETag(cleanLinks));
			}
			if (isInvalid) Data.ignoreCleanTag(true);
		}
	}

	if (data.filterShow !== undefined) {
		FilterShow = data.filterShow;
	}

	// Set the Remote File contents
	if (doSetRemoteFile) {
		LogTest.log('Test ' + data.name + ': Set RemoteFile');
		remoteFile.set(data.iniRemoteFile);
	}

	// Clear caches to not influence the test
	if (doResetArgs) HOOK_QueryString.reset();
	if (doResetStorage) HOOK_LocalStorage.reset();  //uses QueryString (UrlResolver)
	if (doResetArgs) HOOK_QueryString.reset();  //reset QueryString again
	HOOK_LocalStorage.log();

	// Resume status
	clearStatus();
	resumeStatus();

	// Trigger page initialization
	LogTest.important('Test ' + data.name + ': Start');
	if (doLoad) {
		LogTest.log('Test ' + data.name + ': Call initLinks()');
		try {
			initLinks();
			await HOOK_Ready.wait();
		}
		catch (error) {
			LogTest.log('initLinks error: ' + error);
		}
	} else if (doUpdate) {
		LogTest.log('Test ' + data.name + ': Call updateLinksSimple()');
		updateLinksSimple(Data.readLocalLinks());
	} else {
		LogTest.log('Test ' + data.name + ': Do not load/update page');
	}

	// If we should set Settings, trigger that and wait for it
	if (doConfigAction) {
		LogTest.log('Test ' + data.name + ': Change Configuration');
		addStatus('/');
		//LogTest.devlog('Prepare ChangeSettings');
		HOOK_ChangeSettings.setConfig(data.cnfLinks);
		let options = [];
		if (data.cnfLoadOpt1 != null) options.push(data.cnfLoadOpt1);
		if (data.cnfLoadOpt2 != null) options.push(data.cnfLoadOpt2);
		if (options.length < 1) options.push('');  //always at least 1 LoadOption
		options.push(data.cnfSaveOpt);  //may be ''
		//LogTest.devlog('Options: ', options);
		HOOK_ChangeSettings.setOptions(options);
		HOOK_ChangeSettings.setAction(data.cnfAction);
		//LogTest.devlog('Trigger ChangeSettings');
		if (HOOK_ChangeSettings.isOpen()) {
			// Assume the SettingsPanel is still open.
			HOOK_ChangeSettings.updateOpenPanel();
		} else {
			await wait();  //this context-switch ensures the openSettings animation is properly done
			showSettingsPanel();
		}
		await HOOK_Ready.wait();
		//LogTest.devlog('Finished ChangeSettings');
	}

	// If we should do a Drag-and-Drop, trigger that and wait for it
	// NB: We use dropLinesTarget() rather than dropLinesXY(), because it
	// is difficult to calculate the (x,y) coordinate of the drop, because:
	// 1) The rendition is not yet stable
	// 2) Items may border each other, so that it is not always possible
	//    to click outside of the Item (depends on CSS!)
	// In practice, going to coordinates does not add much to the test,
	// except unnecessary instabilty in the tests.
	if (doDrop) {
		LogTest.log('Test ' + data.name + ': Perform Drag-and-Drop');
		let dropTarget = null, where = null;
		if (data.dropTarget != null && data.dropWhere != null) {
			// Find dropTarget Item in RenderedItems
			dropTarget = findItemWithTarget(data.dropTarget);
		}
		dropLinesTarget(dropTarget, data.dropWhere, data.dropSource);
		await wait();
	}

	if (doFilter) {
		let searchBox = document.getElementById('SearchBox');
		searchBox.value = '';

		let simKey = ch => {
			let ev = createKeyEvent(ch);
			GlobalKeyDown.do(ev);
			if (getSearchBoxShowing()) {
				if (ev.getDoPropagation()) {
					SearchBoxBeforeKeyDown.do(ev);
				}
				if (ev.getDoPropagation() && ev.getDoDefault() && !ev.isControl()) {
					searchBox.value += ch;
				}
				if (ev.getDoPropagation()) {
					SearchBoxAfterKeyUp.do(ev);
				}
			}
		};

		// Simulate setting the filter string
		LogTest.debug(`Set Filter='${data.filter}' (FilterShow=${FilterShow})`);
		for (let i = 0; i < data.filter.length; ++i) {
			let ch = data.filter.charAt(i);
			if (ch == '\r') ch = 'Enter'
			else if (ch == '\x1B') ch = 'Escape';
			simKey(ch);
		}

		// Let show/hide FilterBox settle down
		await sleep(100);
	} else {
		LogTest.debug('No Filter');
	}

	suspendStatus();

	// Check expected result (only if the expected result is available)
	LogTest.important('Test ' + data.name + ': Verify results');
	if (data.expLinks !== undefined) {
		let links = Data.readLocalLinks();
		if (!linksEqual(links, data.expLinks)) {
			LogTest.error('Test ' + data.name + ': Links (=' + renderValue(links) + ') has not expected value (=' + renderValue(data.expLinks) + ')');
			++result.errors;
		}
	}
	if (data.expNumItems !== undefined) {
		// Count the number of filtered-in links
		let numItems = 0;
		for (let i = 0; i < RenderedItems.length; ++i) {
			let item = RenderedItems[i];
			let fin = item.filterIn;
			if (fin === 0) continue;  //is filtered out
			++numItems;
		}
		if (numItems != data.expNumItems) {
			LogTest.error('Test ' + data.name + ': NumItems (=' + renderValue(numItems) + ') has not expected value (=' + renderValue(data.expNumItems) + ')');
			++result.errors;
		}
	}
	if (data.expCleanLinks !== undefined) {
		let cleanLinks = Data.readCleanLinks();
		if (Data.ignoreCleanTag()) {
			if (cleanLinks == null) {
				cleanLinks = 'INVALID';
			} else {
				cleanLinks = 'INVALID ' + cleanLinks;
			}
		}
		if (!linksEqual(cleanLinks, data.expCleanLinks)) {
			LogTest.error('Test ' + data.name + ': CleanLinks (=' + renderValue(cleanLinks) + ') has not expected value (=' + renderValue(data.expCleanLinks) + ')');
			++result.errors;
		}
	}
	if (data.expDispLinks !== undefined) {
		let dispLinks = Data.getDisplayedLinks();
		if (!linksEqual(dispLinks, data.expDispLinks)) {
			LogTest.error('Test ' + data.name + ': DisplayedLinks (=' + renderValue(dispLinks) + ') has not expected value (=' + renderValue(data.expDispLinks) + ')');
			++result.errors;
		}
	}
	if (data.expConflict !== undefined) {
		let wrong = false;
		let conflictState = Data.getConflictState();  //string if conflict, false if not
		if (data.expConflict === true) {
			wrong = !conflictState;  //wrong if conflictState not truthy
		} else if (data.expConflict === false) {
			wrong = !!conflictState;  //wrong if conflictState not falsy
		} else {
			wrong = conflictState != data.expConflict;
		}
		if (wrong) {
			LogTest.error('Test ' + data.name + ': ConflictState (=' + renderValue(conflictState) + ') does not match expected value (=' + renderValue(data.expConflict) + ')');
			++result.errors;
		}
	}
	if (data.expUplDisabled !== undefined) {
		let uploadDisabled = UrlResolver.getUploadDisabled();
		if (data.expUplDisabled) {
			if (uploadDisabled == null) {
				LogTest.error('Test ' + data.name + ': UploadDisabled (=' + renderValue(uploadDisabled) + ') has not expected value (=set)');
				++result.errors;
			}
		} else {
			if (uploadDisabled != null) {
				LogTest.error('Test ' + data.name + ': UploadDisabled (=' + renderValue(uploadDisabled) + ') has not expected value (=not set)');
				++result.errors;
			}
		}
	}
	if (data.expRemoteFile !== undefined) {
		if (data.expRemoteFile != null) {
			let content = remoteFile.content();
			if (!linksEqual(content, data.expRemoteFile)) {
				LogTest.error('Test ' + data.name + ': RemoteFile (=' + renderValue(content) + ') has not expected value (=' + renderValue(data.expRemoteFile) + ')');
				++result.errors;
			}
		}
	}
	if (data.expStatus !== undefined) {
		if (data.expStatus != null) {
			let status = document.getElementById('StatusLine').textContent;
			let curStatus = status.replace(/[^a-zA-Z0-9]/g, '');
			let expStatus = data.expStatus.replace(/[^a-zA-Z0-9]/g, '');
			if (curStatus != expStatus) {
				LogTest.error('Test ' + data.name + ': Status (=' + renderValue(status) + ') has not expected value (=' + renderValue(expStatus) + ')');
				LogTest.debug('Status line: \'' + status + '\'');
				LogTest.debug('Actual string: \'' + curStatus +'\'');
				LogTest.debug('Expected string: \'' + expStatus +'\'');
				if (!SkipExpStatus) ++result.errors;
			}
		}
	}

	if (result.errors == 0) {
		LogTest.important('Tested ' + data.name + ': Pass');
	}

	resumeStatus();

	return result;
}

async function executeTests(test_cases) {
	LogTest.important('Execute tests');
	let result = {
		tests: 0,
		skipped: 0,
		errors: 0,
		failed: [],
	};
	for (let i = 0; i < test_cases.length; ++i) {
		let data = test_cases[i];
		let result1 = await executeTest(data);
		++result.tests;
		result.skipped += result1.skipped;
		result.errors += result1.errors;
		if (result1.errors > 0) {
			result.failed.push(data.name);
			if (StopOnFirstError) return result;
		}
	}
	return result;
}

async function doTests() {
	LogTest.important('Start running tests');

	// Read and execute the tests
	let results = [];
	for (let i = 0; i < TestSets.length; ++i) {
		let test_set = TestSets[i];
		let test_cases = await readTests(test_set);
		let result = await executeTests(test_cases);
		result.name = test_set;
		results.push(result);
		if (result.errors > 0 && StopOnFirstError) break;
	}

	// Prepare results for screen
	let s = 'Test Results:\n';
	for (let i = 0; i < results.length; ++i) {
		let result = results[i];
		s += '* ' + result.name + ': ' + result.tests + ' tests';
		if (result.skipped > 0) {
			s += ', ' + result.skipped + ' skipped';
		}
		if (result.failed.length > 0) {
			s += ', ' + result.failed.length + ' failed';
		} else {
			if (result.skipped == 0) {
				s += ', all passed';
			} else {
				s += ', no errors';
			}
		}
		if (result.errors > 0) {
			s += ' (' + result.errors + ' errors)';
		}
		let len = result.failed.length;
		if (len > 0) {
			let add_dots = false;
			if (len > 20) {
				len = 15;
				add_dots = true;
			}
			for (let j = 0; j < len; ++j) {
				s += '\n- ' + result.failed[j];
			}
			if (add_dots) s += '\n- ...';
		}
		s += '\n';
	}
	alert(s);

	// Make Settings function normal again
	HOOK_ChangeSettings = null;
}

// }}}


// vim: fdm=marker

