package orcloud.bridge;

import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;

import info.openrocket.core.database.motor.ThrustCurveMotorSet;
import info.openrocket.core.database.motor.ThrustCurveMotorSetDatabase;
import info.openrocket.core.document.OpenRocketDocument;
import info.openrocket.core.file.motor.GeneralMotorLoader;
import info.openrocket.core.motor.Motor;
import info.openrocket.core.motor.MotorConfiguration;
import info.openrocket.core.motor.ThrustCurveMotor;
import info.openrocket.core.rocketcomponent.ComponentChangeEvent;
import info.openrocket.core.rocketcomponent.FlightConfigurationId;
import info.openrocket.core.rocketcomponent.MotorMount;
import info.openrocket.core.rocketcomponent.Rocket;
import info.openrocket.core.rocketcomponent.RocketComponent;
import info.openrocket.core.startup.Application;

/**
 * Custom motor files kept in the shared design, so that everyone who opens it can see and use its
 * motors, whoever's file they came from.
 *
 * A session's OpenRocket reads the custom motor files of everyone the design is shared with as it
 * starts (Bridge.writeMotors): a motor from the motor designer, or uploaded, is one of its owner's.
 * When the design uses one, the file is also kept in the design, as the attachment
 * "att:motors/FILE" (the file as the session wrote it, base64) beside decal images and 3D models.
 * Someone opening the design then gets the motor even without such a file of their own, or after
 * its owner removed it or left the design; a session already open loads it into OpenRocket's motor
 * database as it arrives, with no reload of the page. Desktop OpenRocket ignores these entries of a
 * downloaded .ork.
 *
 * Motors are known by OpenRocket's digest of their thrust curve, which the design names (the
 * {@code <digest>} of each {@code <motor>}). A session adds the files of motors the design names,
 * and removes those of motors it no longer names, only with a change of its own or as it opens the
 * design: its periodic snapshots keep the design's motor files as they are, so that a session of
 * before (which keeps no motor files) and one of now never undo each other every few seconds. *
 * A motor's owner can make a new version of it (the motor designer's "Use in OpenRocket"): its new
 * file names the files of the versions it replaces. A session that may edit the design switches
 * the rocket to the new version as it opens ({@link #switchUpdated}), and shares that as an edit of
 * its own; the design then keeps the new file in place of the old one.
 */
final class DesignMotors {
	static final String FOLDER = "motors/";
	private static final String ID = "att:" + FOLDER;
	private static final Pattern NAME = Pattern.compile("[A-Za-z0-9._-]+\\.(?i:eng|rse)");
	private static final Pattern DIGEST = Pattern.compile("<digest>\\s*([^<\\s]+)\\s*</digest>");

	/** A motor file this session has: as the design keeps it (base64), and its motors' digests (null until read; empty if unreadable). */
	private static final class Kept {
		String data;
		Set<String> digests;
	}

	private static final Map<String, Kept> files = new HashMap<>(); // by file name
	private static boolean scanned;
	/** The newest version of a motor file, by the file name of an earlier version. */
	private static final Map<String, String> newer = new LinkedHashMap<>();

	private DesignMotors() {
	}

	/** Whether a shared object id is one of the design's motor files. */
	static boolean isMotorFile(String id) {
		return id.startsWith(ID);
	}

	/** The file name of a motor attachment, or null if it is not one OpenRocket would read. */
	private static String fileName(String id, Model.Obj o) {
		if (!id.startsWith(ID) || o == null || !Model.ATT.equals(o.t) || o.v.get("data") == null) {
			return null;
		}
		String name = id.substring(ID.length());
		return NAME.matcher(name).matches() ? name : null;
	}

	/**
	 * Before OpenRocket starts: the design's motor files, written into this session's motor folder
	 * beside the shared ones (a file of the same name is the same file), for OpenRocket to read as
	 * it starts.
	 */
	static synchronized void writeForStart(Model m) {
		Path dir = OrDoc.motorDir();
		int n = 0;
		for (Map.Entry<String, Model.Obj> e : m.objs.entrySet()) {
			String name = fileName(e.getKey(), e.getValue());
			if (name == null) {
				continue;
			}
			String data = e.getValue().v.get("data");
			try {
				Files.createDirectories(dir);
				Files.writeString(dir.resolve(name), text(name, data), StandardCharsets.UTF_8);
				Kept k = new Kept();
				k.data = data;
				files.put(name, k);
				n++;
			} catch (Exception ex) {
				Log.warn("Skipping the design's motor file " + name + ": " + ex);
			}
		}
		if (n > 0) {
			Log.info("Loaded " + n + " motor file(s) kept in the design");
		}
	}

	/**
	 * The new versions among the shared motor files (file name -> the file names of the versions it
	 * replaces, newest first). A version that is itself replaced leaves its files to the newest.
	 */
	static synchronized void setReplacements(Map<String, List<String>> replaces) {
		newer.clear();
		Set<String> replaced = new HashSet<>();
		for (List<String> earlier : replaces.values()) {
			replaced.addAll(earlier);
		}
		for (Map.Entry<String, List<String>> e : replaces.entrySet()) {
			if (!replaced.contains(e.getKey())) {
				for (String earlier : e.getValue()) {
					if (!earlier.equals(e.getKey())) {
						newer.putIfAbsent(earlier, e.getKey());
					}
				}
			}
		}
	}

	/**
	 * Right after OpenRocket opened the design: the motors of earlier versions of a motor file
	 * replaced in the rocket by their newest version, with their delays and ignition as they were;
	 * {@code undoable}: as an undoable step of OpenRocket's. Fires a change on each motor mount
	 * changed. Returns what was switched ("OLD -> NEW", by designation), or nothing.
	 */
	static synchronized List<String> switchUpdated(OpenRocketDocument doc, boolean undoable) {
		if (newer.isEmpty()) {
			return Collections.emptyList();
		}
		Map<String, ThrustCurveMotor> to = new HashMap<>(); // a motor's digest -> its new version
		Path dir = OrDoc.motorDir();
		for (Map.Entry<String, String> e : newer.entrySet()) {
			Path old = dir.resolve(e.getKey());
			Path now = dir.resolve(e.getValue());
			if (!Files.exists(old) || !Files.exists(now)) {
				continue; // the design has no motor of the earlier version (or the new one is gone)
			}
			try {
				byte[] wasBytes = Files.readAllBytes(old);
				byte[] isBytes = Files.readAllBytes(now);
				List<ThrustCurveMotor> was = read(e.getKey(), wasBytes);
				List<ThrustCurveMotor> is = read(e.getValue(), isBytes);
				// Known from here on, so the next snapshot keeps the new file in the design, and drops the old one.
				remember(e.getKey(), wasBytes, was);
				remember(e.getValue(), isBytes, is);
				for (ThrustCurveMotor m : was) {
					ThrustCurveMotor n = newVersion(m, was, is);
					if (n != null && !n.getDigest().equals(m.getDigest())) {
						to.putIfAbsent(m.getDigest(), n);
					}
				}
			} catch (Exception ex) {
				Log.warn("Could not compare the motor file " + e.getKey() + " with its new version " + e.getValue() + ": " + ex);
			}
		}
		if (to.isEmpty() || !usesAny(doc, to.keySet())) {
			return Collections.emptyList();
		}
		inDatabase(to);
		if (undoable) {
			doc.addUndoPosition("Update motor");
		}
		Set<String> switched = new TreeSet<>();
		for (RocketComponent c : doc.getRocket()) {
			if (!(c instanceof MotorMount) || !((MotorMount) c).isMotorMount()) {
				continue;
			}
			boolean changed = false;
			for (MotorConfiguration mc : configsOf((MotorMount) c)) {
				Motor m = mc.getMotor();
				ThrustCurveMotor n = m instanceof ThrustCurveMotor ? to.get(((ThrustCurveMotor) m).getDigest()) : null;
				if (n != null) {
					mc.setMotor(n); // the delay and ignition stay
					changed = true;
					switched.add(m.getDesignation() + " -> " + n.getDesignation());
				}
			}
			if (changed) {
				c.fireComponentChangeEvent(ComponentChangeEvent.MOTOR_CHANGE);
			}
		}
		for (String s : switched) {
			Log.info("Motor updated to its new version: " + s);
		}
		return new ArrayList<>(switched);
	}

	/** The newest version of a motor file this session knows of, or null. */
	static synchronized String newestOf(String name) {
		return newer.get(name);
	}

	private static void remember(String name, byte[] bytes, List<ThrustCurveMotor> motors) {
		Kept k = files.computeIfAbsent(name, x -> new Kept());
		if (k.data == null) {
			k.data = Base64.getEncoder().encodeToString(bytes);
		}
		if (k.digests == null) {
			k.digests = digestsOf(motors);
		}
	}

	/** The new version of motor {@code m} of an earlier file: the only one, or the one of the same designation. */
	private static ThrustCurveMotor newVersion(ThrustCurveMotor m, List<ThrustCurveMotor> was, List<ThrustCurveMotor> is) {
		if (was.size() == 1 && is.size() == 1) {
			return is.get(0);
		}
		ThrustCurveMotor found = null;
		for (ThrustCurveMotor n : is) {
			if (n.getDesignation().equalsIgnoreCase(m.getDesignation())) {
				if (found != null) {
					return null; // more than one: no telling which
				}
				found = n;
			}
		}
		return found;
	}

	/** A mount's motor configurations, each once (the default too). */
	private static List<MotorConfiguration> configsOf(MotorMount mount) {
		Set<MotorConfiguration> seen = Collections.newSetFromMap(new IdentityHashMap<>());
		List<MotorConfiguration> out = new ArrayList<>();
		MotorConfiguration d = mount.getDefaultMotorConfig();
		if (d != null && seen.add(d)) {
			out.add(d);
		}
		for (java.util.Iterator<MotorConfiguration> it = mount.getMotorIterator(); it.hasNext();) {
			MotorConfiguration mc = it.next();
			if (mc != null && seen.add(mc)) {
				out.add(mc);
			}
		}
		return out;
	}

	private static boolean usesAny(OpenRocketDocument doc, Set<String> digests) {
		for (RocketComponent c : doc.getRocket()) {
			if (c instanceof MotorMount && ((MotorMount) c).isMotorMount()) {
				for (MotorConfiguration mc : configsOf((MotorMount) c)) {
					if (mc.getMotor() instanceof ThrustCurveMotor && digests.contains(((ThrustCurveMotor) mc.getMotor()).getDigest())) {
						return true;
					}
				}
			}
		}
		return false;
	}

	/** The new versions as OpenRocket's motor database has them (it read their files as it started; added if not). */
	private static void inDatabase(Map<String, ThrustCurveMotor> to) {
		ThrustCurveMotorSetDatabase db = Application.getThrustCurveMotorSetDatabase();
		Map<String, ThrustCurveMotor> have = new HashMap<>();
		for (ThrustCurveMotorSet set : db.getMotorSets()) {
			for (ThrustCurveMotor x : set.getMotors()) {
				have.putIfAbsent(x.getDigest(), x);
			}
		}
		for (Map.Entry<String, ThrustCurveMotor> e : to.entrySet()) {
			ThrustCurveMotor n = have.get(e.getValue().getDigest());
			if (n == null) {
				db.addMotor(e.getValue());
				have.put(e.getValue().getDigest(), e.getValue());
			} else {
				e.setValue(n);
			}
		}
	}

	/** Whether the design has motor files this session has not read: {@link #loadNew} would add motors. */
	static synchronized boolean needsLoading(Model target) {
		Path dir = OrDoc.motorDir();
		for (Map.Entry<String, Model.Obj> e : target.objs.entrySet()) {
			if (!isMotorFile(e.getKey())) {
				continue;
			}
			String name = fileName(e.getKey(), e.getValue());
			if (name != null && !files.containsKey(name) && !Files.exists(dir.resolve(name))) {
				return true;
			}
		}
		return false;
	}

	/**
	 * While OpenRocket runs, on the event thread, right before the rocket is loaded again from the
	 * design: its motor files that reached it since this session started, added to OpenRocket's
	 * motor database (and the motor selector). Returns the motors added.
	 */
	static synchronized List<ThrustCurveMotor> loadNew(Model target) {
		List<ThrustCurveMotor> added = new ArrayList<>();
		Path dir = OrDoc.motorDir();
		ThrustCurveMotorSetDatabase db = null;
		Set<String> have = null;
		for (Map.Entry<String, Model.Obj> e : target.objs.entrySet()) {
			String name = isMotorFile(e.getKey()) ? fileName(e.getKey(), e.getValue()) : null;
			if (name == null || files.containsKey(name)) {
				continue;
			}
			Kept k = new Kept();
			k.data = e.getValue().v.get("data");
			files.put(name, k);
			Path p = dir.resolve(name);
			if (Files.exists(p)) {
				continue; // someone's file, read by OpenRocket as it started
			}
			try {
				String text = text(name, k.data);
				Files.createDirectories(dir);
				Files.writeString(p, text, StandardCharsets.UTF_8);
				List<ThrustCurveMotor> motors = read(name, text.getBytes(StandardCharsets.UTF_8));
				k.digests = digestsOf(motors);
				if (db == null) {
					db = Application.getThrustCurveMotorSetDatabase();
					have = new HashSet<>();
					for (ThrustCurveMotorSet set : db.getMotorSets()) {
						for (ThrustCurveMotor x : set.getMotors()) {
							have.add(x.getDigest());
						}
					}
				}
				for (ThrustCurveMotor motor : motors) {
					if (have.add(motor.getDigest())) {
						db.addMotor(motor);
						added.add(motor);
						Log.info("Motor from the design: " + motor.getDesignation() + " (" + name + ")");
					}
				}
			} catch (Exception ex) {
				k.digests = Collections.emptySet();
				Log.warn("Could not read the design's motor file " + name + ": " + ex);
			}
		}
		return added;
	}

	/** Logs which of the motors just added the rocket, loaded again, now has. */
	static void logFound(OpenRocketDocument doc, List<ThrustCurveMotor> added) {
		Set<String> digests = digestsOf(added);
		Set<String> found = new TreeSet<>();
		Rocket rocket = doc.getRocket();
		for (RocketComponent c : rocket) {
			if (c instanceof MotorMount && ((MotorMount) c).isMotorMount()) {
				for (FlightConfigurationId id : rocket.getIds()) {
					Motor m = ((MotorMount) c).getMotorConfig(id).getMotor();
					if (m instanceof ThrustCurveMotor && digests.contains(((ThrustCurveMotor) m).getDigest())) {
						found.add(m.getDesignation());
					}
				}
			}
		}
		if (!found.isEmpty()) {
			Log.info("In the rocket now: " + String.join(", ", found));
		}
	}

	/**
	 * The design's motor files for a snapshot {@code m} of the document, put into {@code atts}
	 * (entry name -> base64) with its other attachments. {@code shared} is the design as this
	 * session last had it. With {@code change} (a change of this session's own, or the design just
	 * opened) the files of the motors the snapshot names are added, and those of motors it no longer
	 * names removed; without, the design's motor files stay as they are.
	 */
	static synchronized void attach(Model m, Model shared, boolean change, Map<String, String> atts) {
		Map<String, String> kept = new HashMap<>();
		if (shared != null) {
			for (Map.Entry<String, Model.Obj> e : shared.objs.entrySet()) {
				if (isMotorFile(e.getKey()) && Model.ATT.equals(e.getValue().t) && e.getValue().v.get("data") != null) {
					kept.put(e.getKey().substring(ID.length()), e.getValue().v.get("data"));
				}
			}
		}
		// Once the files are read, a session with none (most) has nothing to add or remove.
		if (change && (!scanned || !files.isEmpty())) {
			Set<String> named = named(m);
			if (!scanned && !named.isEmpty()) {
				scan();
			}
			for (Map.Entry<String, Kept> e : files.entrySet()) {
				Kept k = e.getValue();
				if (k.digests != null && k.data != null && !Collections.disjoint(k.digests, named)) {
					kept.putIfAbsent(e.getKey(), k.data);
				}
			}
			kept.keySet().removeIf(name -> {
				Kept k = files.get(name);
				// A file this session could not read stays: someone else's OpenRocket may.
				return k != null && k.digests != null && !k.digests.isEmpty() && Collections.disjoint(k.digests, named);
			});
		}
		for (Map.Entry<String, String> e : kept.entrySet()) {
			atts.put(FOLDER + e.getKey(), e.getValue());
		}
	}

	/** The digests of the motors the design names. */
	private static Set<String> named(Model m) {
		Set<String> out = new HashSet<>();
		for (Model.Obj o : m.objs.values()) {
			String xml = o.v.get("motormount");
			if (xml != null) {
				Matcher d = DIGEST.matcher(xml);
				while (d.find()) {
					out.add(d.group(1));
				}
			}
		}
		return out;
	}

	/**
	 * Reads the motors of the files in this session's motor folder once, as the design opens (its
	 * first snapshot): which file each motor of the design came from.
	 */
	private static void scan() {
		scanned = true;
		try (Stream<Path> list = Files.list(OrDoc.motorDir())) {
			for (Path p : (Iterable<Path>) list::iterator) {
				String name = p.getFileName().toString();
				if (!NAME.matcher(name).matches()) {
					continue;
				}
				Kept k = files.computeIfAbsent(name, x -> new Kept());
				if (k.digests != null) {
					continue;
				}
				try {
					byte[] bytes = Files.readAllBytes(p);
					if (k.data == null) {
						k.data = Base64.getEncoder().encodeToString(bytes);
					}
					k.digests = digestsOf(read(name, bytes));
				} catch (Exception ex) {
					k.digests = Collections.emptySet();
				}
			}
		} catch (Exception ex) {
			Log.warn("Could not list the custom motor files: " + ex);
		}
	}

	private static String text(String name, String base64) {
		return OrDoc.tidyMotorFile(name, new String(Base64.getDecoder().decode(base64), StandardCharsets.UTF_8));
	}

	/** The motors of a file, as OpenRocket reads them. */
	private static List<ThrustCurveMotor> read(String name, byte[] bytes) throws Exception {
		List<ThrustCurveMotor> out = new ArrayList<>();
		for (ThrustCurveMotor.Builder b : new GeneralMotorLoader().load(new ByteArrayInputStream(bytes), name)) {
			out.add(b.build());
		}
		return out;
	}

	private static Set<String> digestsOf(List<ThrustCurveMotor> motors) {
		Set<String> out = new HashSet<>();
		for (ThrustCurveMotor m : motors) {
			out.add(m.getDigest());
		}
		return out;
	}
}
